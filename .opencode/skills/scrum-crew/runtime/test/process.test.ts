import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcess } from "../src/process.ts";

async function waitForFile(path: string, needle: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path) && readFileSync(path, "utf8").includes(needle)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${needle} in ${path}`);
}

test("runProcess streams stdout and stderr to log files before the process exits", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-loop-process-"));
  const release = join(dir, "release");
  const stdoutPath = join(dir, "logs", "step.stdout.jsonl");
  const stderrPath = join(dir, "logs", "step.stderr.log");
  const script = [
    "const fs = require('fs');",
    "process.stdout.write('first\\n');",
    "process.stderr.write('oops\\n');",
    "const timer = setInterval(() => {",
    "  if (fs.existsSync(process.argv[1]) || Date.now() - started > 5000) {",
    "    clearInterval(timer);",
    "    process.stdout.write('second\\n');",
    "  }",
    "}, 10);",
    "const started = Date.now();",
  ].join("\n");

  let settled = false;
  const pending = runProcess({
    command: process.execPath,
    args: ["-e", script, release],
    cwd: dir,
    stdoutPath,
    stderrPath,
  }).then((result) => {
    settled = true;
    return result;
  });

  await waitForFile(stdoutPath, "first\n");
  await waitForFile(stderrPath, "oops\n");
  assert.equal(settled, false, "log files must be visible while the process is still running");
  writeFileSync(release, "go\n");

  const result = await pending;
  assert.equal(result.exitCode, 0);
  assert.equal(readFileSync(stdoutPath, "utf8"), "first\nsecond\n");
  assert.equal(readFileSync(stderrPath, "utf8"), "oops\n");
});

test("runProcess truncates log files at start and preserves raw UTF-8 bytes split across chunks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-loop-process-"));
  const stdoutPath = join(dir, "step.stdout.jsonl");
  writeFileSync(stdoutPath, "stale output from a previous run\n");
  const payload = Buffer.from('{"t":"привет"}\n', "utf8");
  const cut = 9;
  const script = [
    "const payload = Buffer.from(process.argv[1], 'base64');",
    "process.stdout.write(payload.subarray(0, Number(process.argv[2])));",
    "setTimeout(() => process.stdout.write(payload.subarray(Number(process.argv[2]))), 40);",
  ].join("\n");

  const result = await runProcess({
    command: process.execPath,
    args: ["-e", script, payload.toString("base64"), String(cut)],
    cwd: dir,
    stdoutPath,
  });

  assert.equal(result.exitCode, 0);
  const log = readFileSync(stdoutPath, "utf8");
  assert.equal(log, '{"t":"привет"}\n');
  assert.equal(log.includes("stale output"), false);
});

test("runProcess caps streamed log files and marks truncation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-loop-process-"));
  const stdoutPath = join(dir, "capped.stdout.log");
  const script = "process.stdout.write('x'.repeat(5000));";
  const result = await runProcess({
    command: process.execPath,
    args: ["-e", script],
    cwd: dir,
    stdoutPath,
    maxLogBytes: 256,
  });
  assert.equal(result.exitCode, 0);
  const log = readFileSync(stdoutPath, "utf8");
  assert.ok(log.length < 400, `log must be bounded, got ${log.length}`);
  assert.match(log, /\[log truncated\]/);
});
