import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import type { CommandResult } from "./types.ts";
import { ensureDir, errorMessage } from "./util.ts";
import { dirname } from "node:path";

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
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
    } catch {
      // ignore
    }
    return;
  }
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

export function runProcess(options: ProcessOptions): Promise<CommandResult> {
  return new Promise((resolveResult) => {
    const args = options.args ?? [];
    const maxBytes = options.maxBufferBytes ?? 4 * 1024 * 1024;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let stopped = false;
    let settled = false;
    let child;
    try {
      child = spawn(options.command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        shell: options.shell ?? false,
        detached: process.platform !== "win32",
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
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
      if (Buffer.byteLength(current, "utf8") >= maxBytes) return current;
      return `${current}${chunk.toString("utf8")}`;
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = append(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = append(stderr, chunk);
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
      if (options.stdoutPath) {
        ensureDir(dirname(options.stdoutPath));
        writeFileSync(options.stdoutPath, stdout);
      }
      if (options.stderrPath) {
        ensureDir(dirname(options.stderrPath));
        writeFileSync(options.stderrPath, stderr);
      }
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
