import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeAgentRunner, OpenCodeAgentRunner } from "../src/adapters.ts";
import type { AgentRunRequest, AgentRunResult } from "../src/adapters.ts";
import { defaultConfig } from "../src/config.ts";
import type { LoopContext } from "../src/loop-context.ts";
import { addUsage, newRunState } from "../src/loop-support.ts";
import { Store } from "../src/store.ts";

function makeRunner(
  scriptBody: string,
): { runner: OpenCodeAgentRunner; cwd: string; config: ReturnType<typeof defaultConfig>; logDir: string; stateFile: string } {
  const dir = mkdtempSync(join(tmpdir(), "crew-loop-adapter-"));
  const binary = join(dir, "opencode");
  const stateFile = join(dir, "state.json");
  writeFileSync(stateFile, JSON.stringify({ calls: 0 }));
  writeFileSync(
    binary,
    `#!/usr/bin/env node\nconst fs = require("node:fs");\nconst stateFile = ${JSON.stringify(stateFile)};\n${scriptBody}\n`,
  );
  chmodSync(binary, 0o755);
  const config = defaultConfig();
  config.agent.opencode.binary = binary;
  const logDir = join(dir, "logs");
  return { runner: new OpenCodeAgentRunner(), cwd: dir, config, logDir, stateFile };
}

function request(
  config: ReturnType<typeof defaultConfig>,
  cwd: string,
  logDir: string,
  sessionId: string | null,
  usageBaseline: { tokens: number | null; costUsd: number | null } | null = null,
): AgentRunRequest {
  return {
    root: cwd,
    runId: "run-1",
    cwd,
    taskId: "01.1",
    sprint: 1,
    phase: "WORKING",
    attempt: 1,
    round: 0,
    role: "worker",
    key: "worker:1",
    agent: "scrum-worker",
    model: null,
    sessionId,
    prompt: "test",
    logDir,
    timeoutMs: 10_000,
    shouldStop: () => false,
    config,
    usageBaseline,
  };
}

const CUMULATIVE_SCRIPT = `
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
if (args[0] === "run") {
  state.calls += 1;
  fs.writeFileSync(stateFile, JSON.stringify(state));
  const cost = 0.01 * state.calls;
  const total = 150 * state.calls;
  console.log(JSON.stringify({ type: "step_finish", sessionID: "ses_1", agent: "scrum-worker", part: { cost: 0.01, tokens: { input: 100, output: 50 } } }));
  process.exit(0);
}
if (args[0] === "session" && args[1] === "export") {
  const cost = 0.01 * state.calls;
  const total = 150 * state.calls;
  console.log(JSON.stringify({ info: { session: { cost, tokens: { input: total, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, agent: "scrum-worker" } } }));
  process.exit(0);
}
process.exit(2);
`;

test("fresh and resumed sessions add only the increment from cumulative export usage", async () => {
  const { runner, cwd, config, logDir } = makeRunner(CUMULATIVE_SCRIPT);
  const first = await runner.run(request(config, cwd, logDir, null));
  assert.equal(first.usage?.tokens, 150);
  assert.equal(first.usage?.costUsd, 0.01);
  assert.equal(first.usageSource, "export");
  assert.equal(first.sessionUsage?.tokens, 150);

  const second = await runner.run(request(config, cwd, logDir, "ses_1", first.sessionUsage));
  assert.equal(second.usage?.tokens, 150, "resumed call must not add prior 150 tokens again");
  assert.equal(second.usage?.costUsd, 0.01);
  assert.equal(second.usageSource, "export");
  assert.equal(second.sessionUsage?.tokens, 300);
});

test("export failure falls back to stream and keeps a known session baseline", async () => {
  const script = `
const args = process.argv.slice(2);
if (args[0] === "run") {
  console.log(JSON.stringify({ type: "step_finish", sessionID: "ses_2", part: { cost: 0.02, tokens: { input: 70, output: 5 } } }));
  process.exit(0);
}
process.exit(1);
`;
  const { runner, cwd, config, logDir } = makeRunner(script);
  const result = await runner.run(request(config, cwd, logDir, "ses_2", { tokens: 100, costUsd: 0.01 }));
  assert.equal(result.usage?.tokens, 75);
  assert.equal(result.usageSource, "stream");
  assert.equal(result.sessionUsage?.tokens, 175);
  assert.match(result.usageWarning ?? "", /export/);
});

test("legacy resumed session without baseline uses stream instead of trusting cumulative export", async () => {
  const script = `
const args = process.argv.slice(2);
if (args[0] === "run") {
  console.log(JSON.stringify({ type: "step_finish", sessionID: "ses_old", part: { cost: 0.02, tokens: { input: 40, output: 5 } } }));
  process.exit(0);
}
if (args[0] === "session") {
  console.log(JSON.stringify({ info: { session: { cost: 3.0, tokens: { input: 3000, output: 0 }, agent: "scrum-worker" } } }));
  process.exit(0);
}
process.exit(2);
`;
  const { runner, cwd, config, logDir } = makeRunner(script);
  const result = await runner.run(request(config, cwd, logDir, "ses_old", null));
  assert.equal(result.usage?.tokens, 45);
  assert.equal(result.usage?.costUsd, 0.02);
  assert.equal(result.usageSource, "stream");
  assert.equal(result.sessionUsage, null);
  assert.match(result.usageWarning ?? "", /baseline/);
});

test("legacy resumed session without baseline and stream reports missing usage, not cumulative export", async () => {
  const script = `
const args = process.argv.slice(2);
if (args[0] === "run") {
  console.log(JSON.stringify({ type: "text", sessionID: "ses_old" }));
  process.exit(0);
}
if (args[0] === "session") {
  console.log(JSON.stringify({ info: { session: { cost: 3.0, tokens: { input: 3000, output: 0 }, agent: "scrum-worker" } } }));
  process.exit(0);
}
process.exit(2);
`;
  const { runner, cwd, config, logDir } = makeRunner(script);
  const result = await runner.run(request(config, cwd, logDir, "ses_old", null));
  assert.equal(result.usage, null);
  assert.equal(result.usageSource, null);
  assert.match(result.usageWarning ?? "", /baseline|no usage/);
});

test("missing stream and export usage reports null with a warning", async () => {
  const script = `
const args = process.argv.slice(2);
if (args[0] === "run") {
  console.log(JSON.stringify({ type: "text", sessionID: "ses_none" }));
  process.exit(0);
}
process.exit(1);
`;
  const { runner, cwd, config, logDir } = makeRunner(script);
  const result = await runner.run(request(config, cwd, logDir, null));
  assert.equal(result.usage, null);
  assert.equal(result.usageSource, null);
  assert.match(result.usageWarning ?? "", /no usage/);
  assert.equal(result.sessionUsage, null);
});

test("fake adapter reports per-call usage without session baseline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-loop-fake-"));
  const scenarioFile = join(dir, "scenario.json");
  writeFileSync(
    scenarioFile,
    JSON.stringify({ steps: { "worker:1": { usage: { tokens: 100, costUsd: 0.01 } } } }),
  );
  const config = defaultConfig();
  config.agent.adapter = "fake";
  config.agent.fake.scenarioFile = scenarioFile;
  const req = request(config, dir, join(dir, "logs"), null);
  req.root = dir;
  const result = await new FakeAgentRunner().run(req);
  assert.equal(result.usage?.tokens, 100);
  assert.equal(result.usageSource, "fake");
  assert.equal(result.sessionUsage, null);
});

test("addUsage accumulates only per-call deltas into run, task, role and session usage", () => {
  const root = mkdtempSync(join(tmpdir(), "crew-loop-usage-"));
  const config = defaultConfig();
  const store = new Store(root);
  const run = newRunState("run-usage", 1, config, null);
  run.taskId = "01.1";
  const ctx = { store, config, run } as unknown as LoopContext;
  const makeResult = (tokens: number, cumulative: number): AgentRunResult => ({
    sessionId: "ses_1",
    exitCode: 0,
    timedOut: false,
    stopped: false,
    usage: { tokens, costUsd: 0.01 },
    usageSource: "export",
    usageWarning: null,
    sessionUsage: { tokens: cumulative, costUsd: 0.01 * (cumulative / 100) },
    stdoutLog: "",
    stderrLog: "",
    error: null,
  });
  addUsage(ctx, makeResult(100, 100), "worker");
  addUsage(ctx, makeResult(50, 150), "worker");
  assert.equal(run.usage.tokens, 150);
  assert.equal(run.usage.taskTokens, 150);
  assert.equal(run.usage.byRole?.worker?.tokens, 150);
  assert.equal(run.usage.byTask["01.1"]?.tokens, 150);
  assert.equal(run.usage.sessions?.ses_1?.tokens, 150);
});
