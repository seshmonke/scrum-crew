import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildSnapshot, summarizeEvent } from "../src/ui-model.ts";

const NOW = new Date("2026-12-18T12:00:00.000Z");
const STEP_START = "2026-12-18T11:59:50.000Z";

function baseState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    phase: "BUILDING",
    sprint: 1,
    cycle: 1,
    updated_at: "2026-12-18T11:59:55.000Z",
    stop: false,
    human_gate: null,
    notes: "",
    active_run: "run-1",
    last_run: "run-1",
    ...overrides,
  };
}

function baseRun(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    id: "run-1",
    sprint: 1,
    status: "running",
    createdAt: "2026-12-18T11:00:00.000Z",
    updatedAt: "2026-12-18T11:59:55.000Z",
    baseRef: "main",
    baseSha: null,
    taskId: "01.1",
    phase: "WORKING",
    attempt: 1,
    reviewRound: 0,
    ciRedCycles: 0,
    workerSession: "ses_secret",
    reviewerSession: null,
    securitySession: null,
    currentStep: { name: "worker:worker:1", key: "worker:1", startedAt: STEP_START },
    pause: null,
    usage: { tokens: 1200, costUsd: 0.02, taskTokens: null, taskCostUsd: null, byTask: {}, usageMissing: false },
    processedTasks: [],
    stopReason: null,
    lastError: null,
    pendingAnswer: null,
    resumeAfterQuestion: false,
    maxTasks: null,
    taskStartedAt: "2026-12-18T11:55:00.000Z",
    pr: null,
    branch: "task/01.1-answer",
    worktree: "/abs/secret/.worktrees/01.1-answer",
    configHash: "hash",
    ...overrides,
  };
}

function toolLine(tool: string, input: Record<string, unknown>, timestampMs = Date.parse("2026-12-18T11:59:52.000Z")): string {
  return JSON.stringify({
    type: "tool_use",
    timestamp: timestampMs,
    part: { type: "tool", tool, state: { status: "completed", input } },
  });
}

function setup(options: {
  state?: Record<string, unknown> | null;
  run?: Record<string, unknown> | null;
  tier?: string;
  events?: string;
  logs?: Record<string, { content: string; mtime: Date }>;
  board?: boolean;
} = {}): string {
  const root = mkdtempSync(join(tmpdir(), "crew-loop-ui-model-"));
  const scrum = join(root, ".scrum");
  mkdirSync(join(scrum, "sprints", "01", "tasks", "01.1"), { recursive: true });
  mkdirSync(join(scrum, "runs", "run-1", "01.1"), { recursive: true });
  const state = options.state === undefined ? baseState() : options.state;
  if (state) writeFileSync(join(scrum, "state.json"), JSON.stringify(state));
  if (options.board !== false) {
    writeFileSync(
      join(scrum, "board.json"),
      JSON.stringify({
        schema: 1,
        updated_at: "2026-12-18T11:59:55.000Z",
        tasks: [
          {
            id: "01.1",
            title: "Add answer module",
            status: "in_progress",
            sprint: 1,
            owner: "scrum-worker",
            brief: "sprints/01/tasks/01.1/brief.md",
            depends_on: [],
            pr: null,
          },
        ],
      }),
    );
  }
  writeFileSync(
    join(scrum, "sprints", "01", "tasks", "01.1", "brief.md"),
    `---\ntask: "01.1"\nsprint: 1\nslug: "answer"\ntier: ${options.tier ?? "T1"}\nchange: "No spec change: test"\nowns:\n  - "src/"\nhuman_gates: []\n---\n\n# Brief\n`,
  );
  const run = options.run === undefined ? baseRun() : options.run;
  if (run) writeFileSync(join(scrum, "runs", "run-1", "run.json"), JSON.stringify(run));
  if (options.events !== undefined) writeFileSync(join(scrum, "events.jsonl"), options.events);
  for (const [name, log] of Object.entries(options.logs ?? {})) {
    const path = join(scrum, "runs", "run-1", "01.1", name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, log.content);
    utimesSync(path, log.mtime, log.mtime);
  }
  return root;
}

test("buildSnapshot returns a calm empty snapshot for a directory without .scrum data", () => {
  const root = mkdtempSync(join(tmpdir(), "crew-loop-ui-empty-"));
  const snap = buildSnapshot(root, { now: NOW });
  assert.equal(snap.version, 1);
  assert.equal(snap.mode, "empty");
  assert.equal(snap.run, null);
  assert.deepEqual(snap.events, []);
  assert.equal(snap.stage.flowStep, "idle");
  assert.equal(snap.stage.wait, false);
  assert.equal(snap.roles.worker.status, "idle");
  assert.equal(snap.roles.security.status, "asleep");
  assert.ok(snap.warnings.length > 0);
});

test("buildSnapshot maps a live WORKING step to the worker and wakes security only for T2", () => {
  const snap = buildSnapshot(setup(), { now: NOW });
  assert.equal(snap.mode, "live");
  assert.equal(snap.project.startsWith("crew-loop-ui-model-"), true);
  assert.equal(snap.run?.active, true);
  assert.equal(snap.run?.taskTitle, "Add answer module");
  assert.equal(snap.run?.taskTier, "T1");
  assert.equal(snap.stage.flowStep, "worker");
  assert.equal(snap.roles.worker.status, "working");
  assert.equal(snap.roles.worker.bubble, "пишет код");
  assert.equal(snap.roles.worker.bubbleAt, null);
  assert.equal(snap.roles.runtime.status, "idle");
  assert.equal(snap.roles.security.status, "asleep");
  assert.equal(snap.activity.available, false);
  const json = JSON.stringify(snap);
  assert.equal(json.includes("/abs/secret"), false);
  assert.equal(json.includes("ses_secret"), false);

  const t2 = buildSnapshot(setup({ tier: "T2" }), { now: NOW });
  assert.equal(t2.roles.security.status, "idle");
  assert.equal(t2.roles.security.bubble, null);
});

test("buildSnapshot reads a fresh step log and ignores a stale one", () => {
  const fresh = setup({
    logs: {
      "worker-1.stdout.jsonl": {
        content: `${toolLine("read", { filePath: "/abs/secret/.worktrees/01.1-answer/src/a.ts" })}\n${toolLine("edit", { filePath: "/abs/secret/.worktrees/01.1-answer/src/a.ts" }, Date.parse("2026-12-18T11:59:53.000Z"))}\n{"type":"tool_use","part":`,
        mtime: new Date("2026-12-18T11:59:51.000Z"),
      },
    },
  });
  const snap = buildSnapshot(fresh, { now: NOW });
  assert.equal(snap.activity.available, true);
  assert.equal(snap.activity.current?.label, "правит");
  assert.equal(snap.activity.current?.target, "src/a.ts");
  assert.equal(snap.activity.recent.length, 2);
  assert.equal(snap.roles.worker.bubble, "правит src/a.ts");
  assert.equal(snap.roles.worker.bubbleAt, "2026-12-18T11:59:53.000Z");
  assert.equal(JSON.stringify(snap).includes("/abs/secret"), false);

  const stale = setup({
    logs: {
      "worker-1.stdout.jsonl": {
        content: `${toolLine("edit", { filePath: "/abs/secret/.worktrees/01.1-answer/src/a.ts" })}\n`,
        mtime: new Date("2026-12-18T11:59:30.000Z"),
      },
    },
  });
  const old = buildSnapshot(stale, { now: NOW });
  assert.equal(old.activity.available, false);
  assert.equal(old.roles.worker.bubble, "пишет код");
});

test("buildSnapshot maps runtime, reviewer, security and merge phases", () => {
  const verifying = buildSnapshot(
    setup({
      run: baseRun({ phase: "VERIFYING", currentStep: { name: "verify", key: "verify:1", startedAt: STEP_START } }),
    }),
    { now: NOW },
  );
  assert.equal(verifying.stage.flowStep, "checks");
  assert.equal(verifying.roles.runtime.status, "working");
  assert.match(verifying.roles.runtime.bubble ?? "", /проверяет/);
  assert.equal(verifying.roles.worker.status, "idle");

  const reviewing = buildSnapshot(
    setup({
      run: baseRun({ phase: "REVIEWING", currentStep: { name: "reviewer:reviewer:1", key: "reviewer:1", startedAt: STEP_START } }),
      logs: {
        "reviewer-1.stdout.jsonl": {
          content: `${toolLine("read", { filePath: "/abs/secret/.worktrees/01.1-answer/src/a.ts" })}\n`,
          mtime: new Date("2026-12-18T11:59:51.000Z"),
        },
      },
    }),
    { now: NOW },
  );
  assert.equal(reviewing.stage.flowStep, "review");
  assert.equal(reviewing.roles.reviewer.status, "working");
  assert.equal(reviewing.roles.reviewer.bubble, "читает src/a.ts");
  assert.equal(reviewing.roles.runtime.status, "idle");

  const security = buildSnapshot(
    setup({
      tier: "T2",
      run: baseRun({ phase: "REVIEWING", currentStep: { name: "security:security:1", key: "security:1", startedAt: STEP_START } }),
    }),
    { now: NOW },
  );
  assert.equal(security.stage.flowStep, "security");
  assert.equal(security.roles.security.status, "working");
  assert.equal(security.roles.security.bubble, "проверяет безопасность");
  assert.equal(security.roles.reviewer.status, "idle");

  const merging = buildSnapshot(
    setup({ run: baseRun({ phase: "MERGING", currentStep: { name: "merge", key: "merge:1", startedAt: STEP_START } }) }),
    { now: NOW },
  );
  assert.equal(merging.stage.flowStep, "merge");
  assert.equal(merging.roles.runtime.status, "working");
  assert.match(merging.roles.runtime.bubble ?? "", /вливает/);
});

test("buildSnapshot describes pauses honestly and maps finished runs to the last mode", () => {
  const question = buildSnapshot(
    setup({
      state: baseState({ active_run: "run-1", last_run: "run-1" }),
      run: baseRun({ status: "paused", currentStep: null, pause: { reason: "question", questionId: "01" } }),
    }),
    { now: NOW },
  );
  assert.equal(question.mode, "live");
  assert.equal(question.stage.flowStep, "human");
  assert.equal(question.stage.wait, true);
  assert.match(question.stage.waitText ?? "", /вопрос 01/);
  assert.equal(question.roles.worker.status, "waiting");
  assert.match(question.roles.worker.bubble ?? "", /вопрос 01/);
  assert.equal(question.roles.runtime.status, "idle");

  const gate = buildSnapshot(
    setup({
      state: baseState({ human_gate: ["prod access"] }),
      run: baseRun({ status: "paused", currentStep: null, pause: { reason: "human_gate", gates: ["prod access"] } }),
    }),
    { now: NOW },
  );
  assert.equal(gate.stage.flowStep, "human");
  assert.match(gate.stage.waitText ?? "", /prod access/);
  assert.equal(gate.roles.runtime.status, "idle");

  const budget = buildSnapshot(
    setup({
      run: baseRun({ status: "paused", currentStep: null, pause: { reason: "budget" } }),
    }),
    { now: NOW },
  );
  assert.equal(budget.stage.wait, true);
  assert.equal(budget.stage.flowStep, "human");
  assert.equal(budget.roles.runtime.status, "waiting");
  assert.match((budget.stage.waitText ?? "").toLowerCase(), /бюджет/);

  const finished = buildSnapshot(
    setup({
      state: baseState({ active_run: null, last_run: "run-1" }),
      run: baseRun({ status: "finished", phase: null, taskId: null, currentStep: null, pause: null, processedTasks: ["01.1"] }),
    }),
    { now: NOW },
  );
  assert.equal(finished.mode, "last");
  assert.equal(finished.run?.active, false);
  assert.equal(finished.stage.flowStep, "done");
  assert.equal(finished.stage.wait, false);
  assert.equal(finished.roles.runtime.status, "done");
  assert.equal(finished.roles.worker.status, "idle");

  const stopped = buildSnapshot(
    setup({
      state: baseState({ active_run: "run-1" }),
      run: baseRun({ status: "stopped", currentStep: null, stopReason: "STOP file" }),
    }),
    { now: NOW },
  );
  assert.equal(stopped.stage.wait, false);
  assert.equal(stopped.roles.runtime.status, "idle");
});

test("buildSnapshot rejects a run.json whose id does not match its directory", () => {
  const root = setup({
    run: baseRun({ id: "../outside", lastError: null }),
    logs: {
      "worker-1.stdout.jsonl": {
        content: `${toolLine("edit", { filePath: "/abs/secret/.worktrees/01.1-answer/src/a.ts" })}\n`,
        mtime: new Date("2026-12-18T11:59:51.000Z"),
      },
    },
  });
  const snap = buildSnapshot(root, { now: NOW });
  assert.equal(snap.mode, "empty");
  assert.equal(snap.run, null);
  assert.equal(snap.activity.available, false);
  assert.equal(JSON.stringify(snap).includes("../outside"), false);
  assert.equal(JSON.stringify(snap).includes("/abs/secret"), false);
  assert.ok(snap.warnings.some((warning) => warning.includes("активного запуска")));
});

test("buildSnapshot survives every malformed shape of run.json", () => {
  for (const bad of ["{}", "[]", "42", '"x"', '{"id":5}', '{"id":"other"}', "null"]) {
    const root = setup({ run: null });
    writeFileSync(join(root, ".scrum", "runs", "run-1", "run.json"), bad);
    const snap = buildSnapshot(root, { now: NOW });
    assert.equal(snap.mode, "empty", `shape ${bad} must degrade to empty mode`);
    assert.equal(snap.run, null, `shape ${bad} must not produce a run`);
    assert.ok(snap.warnings.some((warning) => warning.includes("активного запуска")), `shape ${bad} must warn`);
  }
});

test("buildSnapshot does not leak events when no run is selected", () => {
  const root = setup({
    state: baseState({ active_run: null, last_run: null }),
    run: null,
    events: [
      JSON.stringify({ ts: "2026-12-18T11:58:00.000Z", run: "run-1", task: "01.1", type: "task_picked", data: {} }),
      JSON.stringify({ ts: "2026-12-18T11:58:01.000Z", type: "legacy_event", data: {} }),
    ].join("\n") + "\n",
  });
  const snap = buildSnapshot(root, { now: NOW });
  assert.equal(snap.mode, "empty");
  assert.equal(snap.run, null);
  assert.deepEqual(snap.events, []);
});

test("summarizeEvent produces Russian text, roles and handoffs", () => {
  const event = (type: string, data: Record<string, unknown> = {}, task: string | null = "01.1") => ({
    ts: "2026-12-18T11:59:00.000Z",
    type,
    task,
    data,
  });
  const t1 = { taskTier: "T1" };
  const t2 = { taskTier: "T2" };

  const picked = summarizeEvent(event("task_picked", { tier: "T1" }), t1);
  assert.equal(picked.role, "runtime");
  assert.match(picked.text, /01\.1/);
  assert.deepEqual(picked.handoff, { from: "board", to: "worker", tone: "normal" });

  const started = summarizeEvent(event("review_started", { round: 1, security: false }), t1);
  assert.equal(started.role, "reviewer");
  assert.deepEqual(started.handoff, { from: "checks", to: "reviewer", tone: "normal" });
  const secStarted = summarizeEvent(event("review_started", { round: 1, security: true }), t2);
  assert.equal(secStarted.role, "security");
  assert.deepEqual(secStarted.handoff, { from: "reviewer", to: "security", tone: "normal" });

  const rejected = summarizeEvent(event("review_verdict", { verdict: "REQUEST_CHANGES", blocking: 2 }), t1);
  assert.equal(rejected.role, "reviewer");
  assert.equal(rejected.tone, "warn");
  assert.match(rejected.text, /доработку/);
  assert.deepEqual(rejected.handoff, { from: "reviewer", to: "worker", tone: "bad" });

  const approvedT1 = summarizeEvent(event("review_verdict", { verdict: "APPROVE" }), t1);
  assert.equal(approvedT1.tone, "good");
  assert.deepEqual(approvedT1.handoff, { from: "reviewer", to: "merge", tone: "normal" });

  assert.equal(summarizeEvent(event("review_verdict", { verdict: "APPROVE" }), t2).handoff, null);
  const approvedSecurity = summarizeEvent(event("review_verdict", { verdict: "APPROVE", security: true }), t2);
  assert.equal(approvedSecurity.role, "security");
  assert.deepEqual(approvedSecurity.handoff, { from: "security", to: "merge", tone: "normal" });

  const workerDone = summarizeEvent(event("worker_finished", { exit: 0 }), t1);
  assert.equal(workerDone.tone, "good");
  assert.deepEqual(workerDone.handoff, { from: "worker", to: "checks", tone: "normal" });

  const verifyFailed = summarizeEvent(event("verify_failed", { attempt: 1 }), t1);
  assert.equal(verifyFailed.tone, "bad");
  assert.deepEqual(verifyFailed.handoff, { from: "checks", to: "worker", tone: "bad" });

  const done = summarizeEvent(event("task_done"), t1);
  assert.equal(done.celebrate, true);
  assert.equal(done.tone, "good");

  const paused = summarizeEvent(event("paused", { reason: "question", questionId: "01" }), t1);
  assert.equal(paused.role, "human");
  assert.equal(paused.tone, "warn");
  assert.deepEqual(paused.handoff, { from: "hub", to: "human", tone: "wait" });
  assert.match(paused.text, /вопрос 01/);

  const unknown = summarizeEvent(event("something_new", { secret: "x" }), t1);
  assert.equal(unknown.role, "runtime");
  assert.equal(unknown.tone, "neutral");
  assert.equal(unknown.handoff, null);
  assert.equal(unknown.text.includes("secret"), false);
});

test("buildSnapshot filters events by run, handles corrupt lines and sanitizes lastError", () => {
  const lines = [
    JSON.stringify({ ts: "2026-12-18T11:58:00.000Z", run: "run-other", task: "01.1", type: "task_picked", data: {} }),
    JSON.stringify({ ts: "2026-12-18T11:58:01.000Z", run: "run-1", task: "01.1", type: "task_picked", data: { tier: "T1" } }),
    "{broken json",
    ...Array.from({ length: 11 }, (_, index) =>
      JSON.stringify({
        ts: `2026-12-18T11:58:${String(index + 10).padStart(2, "0")}.000Z`,
        run: "run-1",
        task: "01.1",
        type: "attempt_started",
        data: { attempt: index + 2 },
      }),
    ),
    JSON.stringify({ ts: "2026-12-18T11:59:10.000Z", run: "run-1", task: "01.1", type: "task_done", data: {} }),
    '{"ts":"2026-12-18T11:59:30.000Z","run":"run-1","type":"partial',
  ];
  const root = setup({
    run: baseRun({
      lastError:
        "\u001b[31mboom /abs/secret/.worktrees/01.1-answer/src/a.ts TOKEN=supersecret\n\t" + "x".repeat(300),
    }),
    events: `${lines.join("\n")}\n`,
  });
  const snap = buildSnapshot(root, { now: NOW });
  assert.equal(snap.events.length, 10);
  assert.equal(snap.events.at(-1)?.type, "task_done");
  assert.equal(snap.events.at(-1)?.celebrate, true);
  assert.equal(snap.events.some((item) => item.type === "task_picked"), false);
  assert.ok(snap.events.every((item) => item.id.length > 0));
  const err = snap.run?.lastError ?? "";
  assert.ok(err.length <= 180);
  assert.equal(err.includes("\n"), false);
  assert.equal(err.includes("\u001b"), false);
  assert.equal(err.includes("/abs/secret"), false);
  assert.equal(err.includes("supersecret"), false);
  assert.equal(JSON.stringify(snap).includes("/abs/secret"), false);
  assert.equal(JSON.stringify(snap).includes("supersecret"), false);
  assert.match(err, /<worktree>/);
  assert.match(err, /TOKEN=\*\*\*/);
  assert.ok(snap.warnings.length >= 0);
});
