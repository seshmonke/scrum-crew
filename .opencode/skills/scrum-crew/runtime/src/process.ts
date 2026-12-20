import { spawn } from "node:child_process";
import { closeSync, openSync, writeSync } from "node:fs";
import type { CommandResult } from "./types.ts";
import { ensureDir, errorMessage } from "./util.ts";
import { dirname } from "node:path";

const SENSITIVE_ENV_KEYS = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "GIT_ASKPASS",
  "SSH_ASKPASS",
  "SSH_AUTH_SOCK",
]);

export function sanitizedEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || SENSITIVE_ENV_KEYS.has(key.toUpperCase())) continue;
    env[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined || SENSITIVE_ENV_KEYS.has(key.toUpperCase())) continue;
    env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

export interface ProcessOptions {
  command: string;
  args?: string[];
  shell?: boolean;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  shouldStop?: () => boolean;
  stdoutPath?: string;
  stderrPath?: string;
  stdinText?: string;
  maxBufferBytes?: number;
  maxLogBytes?: number;
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // ignore
    }
  }
  setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  }, 1000).unref();
}

function writeAll(fd: number, chunk: Buffer): void {
  let offset = 0;
  while (offset < chunk.length) {
    const written = writeSync(fd, chunk, offset, chunk.length - offset);
    if (written <= 0) return;
    offset += written;
  }
}

export function runProcess(options: ProcessOptions): Promise<CommandResult> {
  return new Promise((resolveResult) => {
    const args = options.args ?? [];
    const maxBytes = options.maxBufferBytes ?? 4 * 1024 * 1024;
    const maxLogBytes = options.maxLogBytes ?? 16 * 1024 * 1024;
    const logBytes = { stdout: 0, stderr: 0 };
    const logTruncated = { stdout: false, stderr: false };
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let stopped = false;
    let settled = false;
    let child;
    let stdoutFd: number | null = null;
    let stderrFd: number | null = null;

    const closeLogs = (): void => {
      for (const fd of [stdoutFd, stderrFd]) {
        if (fd === null) continue;
        try {
          closeSync(fd);
        } catch {
          // ignore close errors
        }
      }
      stdoutFd = null;
      stderrFd = null;
    };
    const writeLog = (kind: "stdout" | "stderr", fd: number | null, chunk: Buffer): void => {
      if (fd === null || logTruncated[kind]) return;
      try {
        const remaining = Math.max(0, maxLogBytes - logBytes[kind]);
        if (chunk.length > remaining) {
          if (remaining > 0) {
            writeAll(fd, chunk.subarray(0, remaining));
            logBytes[kind] += remaining;
          }
          writeAll(fd, Buffer.from("\n[log truncated]\n"));
          logTruncated[kind] = true;
          return;
        }
        writeAll(fd, chunk);
        logBytes[kind] += chunk.length;
      } catch {
        // a log write failure must not take down the control loop
      }
    };

    try {
      if (options.stdoutPath) {
        ensureDir(dirname(options.stdoutPath));
        stdoutFd = openSync(options.stdoutPath, "w");
      }
      if (options.stderrPath) {
        ensureDir(dirname(options.stderrPath));
        stderrFd = openSync(options.stderrPath, "w");
      }
    } catch (error) {
      closeLogs();
      resolveResult({
        exitCode: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        stopped: false,
        signal: null,
        error: errorMessage(error),
      });
      return;
    }
    try {
      child = spawn(options.command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        shell: options.shell ?? false,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      closeLogs();
      resolveResult({
        exitCode: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        stopped: false,
        signal: null,
        error: errorMessage(error),
      });
      return;
    }

    const append = (current: string, chunk: Buffer): string => {
      const used = Buffer.byteLength(current, "utf8");
      if (used >= maxBytes) return current;
      const remaining = maxBytes - used;
      const piece = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      return `${current}${piece.toString("utf8")}`;
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = append(stdout, chunk);
      writeLog("stdout", stdoutFd, chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = append(stderr, chunk);
      writeLog("stderr", stderrFd, chunk);
    });
    if (options.stdinText !== undefined) {
      child.stdin?.end(options.stdinText);
    } else {
      child.stdin?.end();
    }

    let timeoutHandle: NodeJS.Timeout | undefined;
    if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        killTree(child.pid);
      }, options.timeoutMs);
    }
    const stopInterval = options.shouldStop
      ? setInterval(() => {
          if (options.shouldStop?.()) {
            stopped = true;
            killTree(child.pid);
          }
        }, 250)
      : undefined;

    const finish = (exitCode: number | null, signal: NodeJS.Signals | null, error: string | null): void => {
      if (settled) return;
      settled = true;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (stopInterval) clearInterval(stopInterval);
      closeLogs();
      resolveResult({
        exitCode,
        stdout,
        stderr,
        timedOut,
        stopped,
        signal,
        error,
      });
    };

    child.on("error", (error) => {
      finish(null, null, errorMessage(error));
    });
    child.on("close", (code, signal) => {
      finish(code, signal, null);
    });
  });
}
