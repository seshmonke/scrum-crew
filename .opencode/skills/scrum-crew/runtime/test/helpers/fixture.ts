import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";

export interface CliChild {
  child: ReturnType<typeof spawn>;
  done: Promise<{ status: number | null; stdout: string; stderr: string }>;
}

export function spawnCli(project: string, args: string[]): CliChild {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("NODE_TEST_")) delete env[key];
  }
  const child = spawn(process.execPath, [CLI_PATH, ...args], {
    cwd: project,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const done = new Promise<{ status: number | null; stdout: string; stderr: string }>((resolveDone) => {
    child.on("close", (code) => resolveDone({ status: code, stdout, stderr }));
  });
  return { child, done };
}

export async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw new Error("condition was not met in time");
}

const here = dirname(fileURLToPath(import.meta.url));
export const RUNTIME_DIR = resolve(here, "../..");
export const CLI_PATH = join(RUNTIME_DIR, "src/cli.ts");
export const FIXTURE_DIR = join(RUNTIME_DIR, "examples/fixture");

export function copyFixture(mutator?: (projectDir: string) => void): string {
  const base = mkdtempSync(join(tmpdir(), "crew-loop-test-"));
  const project = join(base, "project");
  cpSync(FIXTURE_DIR, project, { recursive: true });
  if (mutator) mutator(project);
  const init = spawnSync("git", ["init", "-b", "main"], { cwd: project, encoding: "utf8" });
  if (init.status !== 0) throw new Error(`git init failed: ${init.stderr}`);
  spawnSync("git", ["config", "user.name", "Test User"], { cwd: project, encoding: "utf8" });
  spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: project, encoding: "utf8" });
  const add = spawnSync("git", ["add", "-A"], { cwd: project, encoding: "utf8" });
  if (add.status !== 0) throw new Error(`git add failed: ${add.stderr}`);
  const commit = spawnSync("git", ["commit", "-m", "fixture"], { cwd: project, encoding: "utf8" });
  if (commit.status !== 0) throw new Error(`git commit failed: ${commit.stderr}`);
  return project;
}

export function runCli(project: string, args: string[], extraEnv: Record<string, string> = {}): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };
  for (const key of Object.keys(env)) {
    if (key.startsWith("NODE_TEST_")) delete env[key];
  }
  const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: project,
    encoding: "utf8",
    env,
    timeout: 60_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

export function readJson<T>(project: string, relativePath: string): T {
  return JSON.parse(readFileSync(join(project, relativePath), "utf8")) as T;
}

export function writeJson(project: string, relativePath: string, value: unknown): void {
  writeFileSync(join(project, relativePath), `${JSON.stringify(value, null, 2)}\n`);
}

export function editFile(project: string, relativePath: string, transform: (content: string) => string): void {
  const path = join(project, relativePath);
  writeFileSync(path, transform(readFileSync(path, "utf8")));
}

export function readScenario(project: string): { steps: Record<string, Record<string, unknown>> } {
  return readJson(project, "scenario.json");
}

export function writeScenario(project: string, scenario: unknown): void {
  writeJson(project, "scenario.json", scenario);
}
