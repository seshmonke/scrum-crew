import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHistoryReader, isSafeRunId } from "../src/ui-history.ts";

const NOW = new Date("2026-12-19T12:00:00.000Z");

function baseRun(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    id,
    sprint: 1,
    status: "finished",
    createdAt: "2026-12-18T10:00:00.000Z",
    updatedAt: "2026-12-18T10:30:00.000Z",
    baseRef: "main",
    baseSha: null,
    taskId: "01.1",
    phase: null,
    attempt: 2,
    reviewRound: 1,
    ciRedCycles: 0,
    workerSession: "ses_secret",
    reviewerSession: null,
    securitySession: null,
    currentStep: null,
    pause: null,
    usage: { tokens: 1200, costUsd: 0.02, taskTokens: null, taskCostUsd: null, byTask: {}, usageMissing: false },
    processedTasks: ["01.1"],
    stopReason: null,
    lastError: null,
    pendingAnswer: null,
    resumeAfterQuestion: false,
    maxTasks: null,
    taskStartedAt: "2026-12-18T10:00:05.000Z",
    pr: 12,
    branch: "task/01.1-answer",
    worktree: "/abs/secret/.worktrees/01.1-answer",
    configHash: "hash",
    ...overrides,
  };
}

function baseState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    phase: "BUILDING",
    sprint: 1,
    cycle: 1,
    updated_at: "2026-12-18T10:30:00.000Z",
    stop: false,
    human_gate: null,
    notes: "",
    active_run: null,
    last_run: "run-1",
    ...overrides,
  };
}

function ev(ts: string, type: string, data: Record<string, unknown> = {}, extra: { run?: string; task?: string | null } = {}): string {
  return JSON.stringify({ ts, run: extra.run ?? "run-1", task: extra.task === undefined ? "01.1" : extra.task, type, data });
}

function setup(options: {
  runs?: Record<string, Record<string, unknown> | string>;
  events?: string;
  state?: Record<string, unknown> | null;
  tier?: string;
  board?: boolean;
} = {}): string {
  const root = mkdtempSync(join(tmpdir(), "crew-loop-ui-history-"));
  const scrum = join(root, ".scrum");
  mkdirSync(join(scrum, "sprints", "01", "tasks", "01.1"), { recursive: true });
  mkdirSync(join(scrum, "runs", "run-1"), { recursive: true });
  const state = options.state === undefined ? baseState() : options.state;
  if (state) writeFileSync(join(scrum, "state.json"), JSON.stringify(state));
  if (options.board !== false) {
    writeFileSync(
      join(scrum, "board.json"),
      JSON.stringify({
        schema: 1,
        updated_at: "2026-12-18T10:30:00.000Z",
        tasks: [{ id: "01.1", title: "Add answer module", status: "done", sprint: 1 }],
      }),
    );
  }
  writeFileSync(
    join(scrum, "sprints", "01", "tasks", "01.1", "brief.md"),
    `---\ntask: "01.1"\nsprint: 1\nslug: "answer"\ntier: ${options.tier ?? "T2"}\nchange: "No spec change: test"\nowns:\n  - "src/"\nhuman_gates: []\n---\n\n# Brief\n`,
  );
  const runs = options.runs ?? { "run-1": baseRun("run-1") };
  for (const [id, run] of Object.entries(runs)) {
    mkdirSync(join(scrum, "runs", id), { recursive: true });
    writeFileSync(join(scrum, "runs", id, "run.json"), typeof run === "string" ? run : JSON.stringify(run));
  }
  if (options.events !== undefined) writeFileSync(join(scrum, "events.jsonl"), options.events);
  return root;
}

function fullT2Events(): string {
  return [
    ev("2026-12-18T10:00:00.000Z", "run_started", { sprint: 1 }),
    ev("2026-12-18T10:00:05.000Z", "task_picked", { tier: "T2", owns: ["src/"], change: "spec" }),
    ev("2026-12-18T10:00:15.000Z", "attempt_started", { attempt: 1, phase: "WORKING", key: "worker:1" }),
    ev("2026-12-18T10:05:15.000Z", "worker_finished", { exit: 0, timedOut: false, error: null }),
    ev("2026-12-18T10:05:30.000Z", "red_probe_passed", { attempt: 1, files: ["src/a.test.ts"] }),
    ev("2026-12-18T10:06:00.000Z", "verify_passed", { attempt: 1, command: "npm test" }),
    ev("2026-12-18T10:06:05.000Z", "review_started", { round: 1, security: false, reviewer: "reviewer" }),
    ev("2026-12-18T10:10:05.000Z", "review_verdict", { verdict: "REQUEST_CHANGES", round: 1, blocking: 2 }),
    ev("2026-12-18T10:10:10.000Z", "attempt_started", { attempt: 2, phase: "FIXING", key: "worker:2" }),
    ev("2026-12-18T10:14:10.000Z", "worker_finished", { exit: 0, timedOut: false }),
    ev("2026-12-18T10:14:20.000Z", "verify_passed", { attempt: 2 }),
    ev("2026-12-18T10:14:25.000Z", "review_started", { round: 1, security: false }),
    ev("2026-12-18T10:18:25.000Z", "review_verdict", { verdict: "APPROVE", round: 1, blocking: 0 }),
    ev("2026-12-18T10:18:30.000Z", "review_started", { round: 1, security: true }),
    ev("2026-12-18T10:20:30.000Z", "review_verdict", { verdict: "APPROVE", round: 1, security: true, blocking: 0 }),
    ev("2026-12-18T10:20:35.000Z", "verify_passed", { attempt: 2, merge: true }),
    ev("2026-12-18T10:20:40.000Z", "pr_opened", { pr: 12 }),
    ev("2026-12-18T10:21:40.000Z", "checks_passed", { pr: 12 }),
    ev("2026-12-18T10:22:40.000Z", "merged", { pr: 12, commit: "abc1234def" }),
    ev("2026-12-18T10:22:45.000Z", "task_done", { commit: "abc1234def", pr: 12 }),
    ev("2026-12-18T10:22:50.000Z", "run_finished", { processed: ["01.1"] }),
  ].join("\n") + "\n";
}

test("isSafeRunId accepts run ids and rejects traversal", () => {
  assert.equal(isSafeRunId("run-20261218-abc"), true);
  assert.equal(isSafeRunId("../run"), false);
  assert.equal(isSafeRunId("a/b"), false);
  assert.equal(isSafeRunId(""), false);
});

test("history reader lists runs newest first, marks active run and degrades on malformed run.json", () => {
  const root = setup({
    runs: {
      "run-1": baseRun("run-1"),
      "run-2": baseRun("run-2", {
        status: "running",
        createdAt: "2026-12-19T10:00:00.000Z",
        updatedAt: "2026-12-19T10:05:00.000Z",
        taskId: "01.1",
        attempt: 1,
        pr: null,
      }),
      "run-bad": "{broken",
    },
    state: baseState({ active_run: "run-2", last_run: "run-2" }),
    events: [
      ev("2026-12-18T10:00:00.000Z", "run_started", {}, { run: "run-1" }),
      ev("2026-12-18T10:22:50.000Z", "run_finished", {}, { run: "run-1" }),
      ev("2026-12-19T10:00:00.000Z", "run_started", {}, { run: "run-2" }),
      ev("2026-12-19T10:00:05.000Z", "task_picked", { tier: "T2" }, { run: "run-2" }),
      JSON.stringify({ ts: "2026-12-19T10:00:06.000Z", type: "phase", phase: "BUILDING" }),
      "{not json",
      "",
    ].join("\n") + "\n",
  });
  const reader = createHistoryReader(root);
  const index = reader.listRuns({ now: NOW });
  assert.equal(index.version, 1);
  assert.equal(index.runs[0]?.id, "run-2");
  assert.equal(index.runs[0]?.active, true);
  assert.equal(index.runs[0]?.status, "running");
  assert.equal(index.runs[0]?.taskTitle, "Add answer module");
  assert.equal(index.runs[0]?.taskTier, "T2");
  assert.equal(index.runs[0]?.eventCount, 2);
  const run1 = index.runs.find((run) => run.id === "run-1");
  assert.equal(run1?.status, "finished");
  assert.equal(run1?.active, false);
  assert.equal(run1?.finishedAt, "2026-12-18T10:30:00.000Z");
  assert.equal(index.runs.some((run) => run.id === "run-bad"), true);
  assert.equal(index.runs.find((run) => run.id === "run-bad")?.status, "unknown");
  assert.ok(index.warnings.some((warning) => warning.includes("run-bad")));
  assert.equal(reader.getTimeline("nope", { now: NOW }), null);
  assert.equal(reader.getTimeline("../run-1", { now: NOW }), null);
});

test("builds a full T2 timeline with all stages, outcomes and entities", () => {
  const root = setup({ events: fullT2Events() });
  const reader = createHistoryReader(root);
  const timeline = reader.getTimeline("run-1", { now: NOW });
  assert.ok(timeline);
  assert.equal(timeline.version, 1);
  assert.equal(timeline.current, null);
  assert.deepEqual(
    timeline.lanes.map((lane) => lane.id),
    ["run", "task", "prepare", "code", "verify", "review", "security", "pr", "merge", "human"],
  );
  const labels = timeline.segments.map((segment) => `${segment.lane}:${segment.label}:${segment.status}:${segment.statusLabel}`);
  assert.ok(labels.includes("prepare:подготовка:ok:готова"));
  assert.ok(labels.includes("code:попытка 1:ok:закончил"));
  assert.ok(labels.includes("verify:проверки:ok:прошли"));
  assert.ok(labels.includes("review:ревью r1:return:на доработку (2)"));
  assert.ok(labels.includes("code:исправление 2:ok:закончил"));
  assert.ok(labels.includes("review:ревью r1:ok:одобрено"));
  assert.ok(labels.includes("security:безопасность r1:ok:одобрено"));
  assert.ok(labels.includes("verify:проверки перед вливанием:ok:прошли"));
  assert.ok(labels.includes("pr:PR #12:ok:CI прошёл"));
  assert.ok(labels.includes("merge:вливание:ok:влито"));
  assert.ok(labels.includes("task:задача 01.1:ok:готова"));
  assert.ok(labels.includes("run:запуск:ok:завершён"));

  const firstReview = timeline.segments.find((segment) => segment.lane === "review" && segment.status === "return");
  assert.equal(firstReview?.startedAt, "2026-12-18T10:06:05.000Z");
  assert.equal(firstReview?.endedAt, "2026-12-18T10:10:05.000Z");
  assert.equal(firstReview?.entity, "раунд 1");

  const merge = timeline.segments.find((segment) => segment.lane === "merge");
  assert.equal(merge?.startedAt, "2026-12-18T10:21:40.000Z");
  assert.equal(merge?.endedAt, "2026-12-18T10:22:40.000Z");
  assert.equal(merge?.entity, "коммит abc1234");

  const mergedEvent = timeline.events.find((event) => event.type === "merged");
  assert.equal(mergedEvent?.lane, "merge");
  assert.equal(mergedEvent?.mark, "ok");
  assert.equal(mergedEvent?.entity, "коммит abc1234");
  assert.equal(mergedEvent?.segmentId, merge?.id);

  const verdict = timeline.events.find((event) => event.type === "review_verdict");
  assert.equal(verdict?.mark, "return");
  assert.equal(verdict?.detail, "блокеров: 2");
  assert.equal(timeline.events.find((event) => event.type === "red_probe_passed")?.lane, "verify");
  assert.equal(timeline.events.find((event) => event.type === "task_picked")?.lane, "task");
  assert.equal(timeline.run.pr, 12);
  assert.equal(timeline.run.commit, "abc1234");
  assert.equal(timeline.run.attempts, 2);
  assert.equal(timeline.run.reviewRounds, 1);
  assert.equal(timeline.run.taskTier, "T2");
  assert.equal(timeline.run.usage.tokens, 1200);
  assert.equal(JSON.stringify(timeline).includes("/abs/secret"), false);
  assert.equal(JSON.stringify(timeline).includes("ses_secret"), false);
});

test("live run exposes the open segment, current marker and active roles", () => {
  const root = setup({
    runs: {
      "run-1": baseRun("run-1", {
        status: "running",
        updatedAt: "2026-12-19T11:59:50.000Z",
        phase: "WORKING",
        attempt: 1,
        reviewRound: 0,
        pr: null,
        currentStep: { name: "worker:worker:1", key: "worker:1", startedAt: "2026-12-19T11:58:00.000Z" },
      }),
    },
    state: baseState({ active_run: "run-1", last_run: "run-1" }),
    tier: "T1",
    events: [
      ev("2026-12-19T11:55:00.000Z", "run_started", {}),
      ev("2026-12-19T11:55:05.000Z", "task_picked", { tier: "T1" }),
      ev("2026-12-19T11:58:00.000Z", "attempt_started", { attempt: 1, phase: "WORKING", key: "worker:1" }),
    ].join("\n") + "\n",
  });
  const timeline = createHistoryReader(root).getTimeline("run-1", { now: NOW });
  assert.ok(timeline);
  assert.equal(timeline.run.active, true);
  assert.deepEqual(
    timeline.lanes.map((lane) => lane.id),
    ["run", "task", "prepare", "code", "verify", "review", "pr", "merge", "human"],
  );
  const code = timeline.segments.find((segment) => segment.lane === "code");
  assert.equal(code?.startedAt, "2026-12-19T11:58:00.000Z");
  assert.equal(code?.endedAt, null);
  assert.equal(code?.status, "running");
  assert.deepEqual(timeline.current, {
    lane: "code",
    role: "worker",
    label: "попытка 1",
    statusLabel: "идёт",
    since: "2026-12-19T11:58:00.000Z",
    segmentId: code?.id,
  });
  const roles = Object.fromEntries(timeline.roles.map((role) => [role.id, role.status]));
  assert.equal(roles.worker, "working");
  assert.equal(roles.runtime, "idle");
  assert.equal(roles.security, "asleep");
  assert.equal(timeline.segments.find((segment) => segment.lane === "run")?.endedAt, null);
  assert.equal(timeline.segments.find((segment) => segment.lane === "task")?.endedAt, null);
});

test("pause and question open a human wait segment and resume continues the stage", () => {
  const root = setup({
    runs: {
      "run-1": baseRun("run-1", { status: "paused", phase: "WORKING", attempt: 1, reviewRound: 0, pr: null }),
    },
    state: baseState({ active_run: "run-1" }),
    tier: "T1",
    events: [
      ev("2026-12-18T10:00:00.000Z", "run_started", {}),
      ev("2026-12-18T10:00:05.000Z", "task_picked", { tier: "T1" }),
      ev("2026-12-18T10:00:10.000Z", "attempt_started", { attempt: 1, phase: "WORKING", key: "worker:1" }),
      ev("2026-12-18T10:02:10.000Z", "worker_finished", { exit: 0, timedOut: false }),
      ev("2026-12-18T10:02:11.000Z", "question_asked", { questionId: "01" }),
      ev("2026-12-18T10:02:12.000Z", "paused", { reason: "question", questionId: "01" }),
    ].join("\n") + "\n",
  });
  const timeline = createHistoryReader(root).getTimeline("run-1", { now: NOW });
  assert.ok(timeline);
  assert.equal(timeline.current?.lane, "human");
  assert.equal(timeline.current?.role, "human");
  assert.equal(timeline.current?.statusLabel, "ждёт ответа");
  const human = timeline.segments.find((segment) => segment.lane === "human");
  assert.equal(human?.startedAt, "2026-12-18T10:02:11.000Z");
  assert.equal(human?.endedAt, null);
  assert.equal(human?.entity, "01");
  assert.equal(human?.eventIds.length, 2);
  const roles = Object.fromEntries(timeline.roles.map((role) => [role.id, role.status]));
  assert.equal(roles.human, "waiting");
  assert.equal(roles.worker, "idle");

  const resumedRoot = setup({
    tier: "T1",
    events: [
      ev("2026-12-18T10:00:00.000Z", "run_started", {}),
      ev("2026-12-18T10:00:05.000Z", "task_picked", { tier: "T1" }),
      ev("2026-12-18T10:00:10.000Z", "attempt_started", { attempt: 1, phase: "WORKING", key: "worker:1" }),
      ev("2026-12-18T10:02:10.000Z", "worker_finished", { exit: 0, timedOut: false }),
      ev("2026-12-18T10:02:11.000Z", "question_asked", { questionId: "01" }),
      ev("2026-12-18T10:02:12.000Z", "paused", { reason: "question", questionId: "01" }),
      ev("2026-12-18T10:05:00.000Z", "question_answered", { questionId: "01" }),
      ev("2026-12-18T10:05:01.000Z", "run_resumed", {}),
      ev("2026-12-18T10:05:02.000Z", "attempt_started", { attempt: 1, phase: "WORKING", key: "worker:1-answer" }),
      ev("2026-12-18T10:06:00.000Z", "worker_finished", { exit: 0, timedOut: false }),
      ev("2026-12-18T10:06:10.000Z", "verify_passed", { attempt: 1 }),
      ev("2026-12-18T10:06:20.000Z", "review_started", { round: 1, security: false }),
      ev("2026-12-18T10:08:20.000Z", "review_verdict", { verdict: "APPROVE", round: 1, blocking: 0 }),
      ev("2026-12-18T10:08:30.000Z", "merged", { pr: null, commit: "abc1234" }),
      ev("2026-12-18T10:08:40.000Z", "task_done", { commit: "abc1234" }),
      ev("2026-12-18T10:08:50.000Z", "run_finished", {}),
    ].join("\n") + "\n",
  });
  const resumed = createHistoryReader(resumedRoot).getTimeline("run-1", { now: NOW });
  assert.ok(resumed);
  const humanDone = resumed.segments.find((segment) => segment.lane === "human");
  assert.equal(humanDone?.status, "ok");
  assert.equal(humanDone?.statusLabel, "ответ получен");
  assert.equal(humanDone?.endedAt, "2026-12-18T10:05:00.000Z");
  const answerCode = resumed.segments.filter((segment) => segment.lane === "code");
  assert.equal(answerCode.length, 2);
  assert.equal(answerCode[1]?.label, "попытка 1");
  assert.deepEqual(
    resumed.lanes.map((lane) => lane.id),
    ["run", "task", "prepare", "code", "verify", "review", "pr", "merge", "human"],
  );
  assert.equal(resumed.segments.find((segment) => segment.lane === "merge")?.entity, "коммит abc1234");
});

test("multi-task run, unknown event, malformed timestamps and deferred task are handled deterministically", () => {
  const root = setup({
    runs: {
      "run-1": baseRun("run-1", {
        status: "running",
        phase: "WORKING",
        taskId: "01.2",
        attempt: 1,
        reviewRound: 0,
        pr: null,
        updatedAt: "2026-12-18T10:03:00.000Z",
      }),
    },
    state: baseState({ active_run: "run-1", last_run: "run-1" }),
    tier: "T1",
    events: [
      ev("2026-12-18T10:00:00.000Z", "run_started", {}),
      ev("2026-12-18T10:00:05.000Z", "task_picked", { tier: "T1" }, { task: "01.1" }),
      ev("2026-12-18T10:00:10.000Z", "attempt_started", { attempt: 1, phase: "WORKING" }, { task: "01.1" }),
      ev("2026-12-18T10:01:10.000Z", "worker_finished", { exit: 0 }, { task: "01.1" }),
      ev("2026-12-18T10:01:20.000Z", "verify_passed", { attempt: 1 }, { task: "01.1" }),
      ev("2026-12-18T10:01:30.000Z", "review_started", { round: 1 }, { task: "01.1" }),
      ev("2026-12-18T10:02:30.000Z", "review_verdict", { verdict: "APPROVE", round: 1, blocking: 0 }, { task: "01.1" }),
      ev("2026-12-18T10:02:40.000Z", "task_done", {}, { task: "01.1" }),
      ev("2026-12-18T10:02:50.000Z", "task_picked", { tier: "T1" }, { task: "01.2" }),
      ev("2026-12-18T10:02:55.000Z", "attempt_started", { attempt: 1, phase: "WORKING" }, { task: "01.2" }),
      ev("2026-12-18T10:03:00.000Z", "mystery_event", { x: 1 }, { task: "01.2" }),
      ev("not-a-date", "run_finished", {}, { task: "01.2" }),
    ].join("\n") + "\n",
  });
  const timeline = createHistoryReader(root).getTimeline("run-1", { now: NOW });
  assert.ok(timeline);
  const taskSegments = timeline.segments.filter((segment) => segment.lane === "task");
  assert.equal(taskSegments.length, 2);
  assert.equal(taskSegments[0]?.label, "задача 01.1");
  assert.equal(taskSegments[0]?.status, "ok");
  assert.equal(taskSegments[1]?.label, "задача 01.2");
  assert.equal(taskSegments[1]?.status, "running");
  const unknown = timeline.events.find((event) => event.type === "mystery_event");
  assert.equal(unknown?.lane, "run");
  assert.equal(unknown?.mark, "info");
  assert.equal(unknown?.text, "mystery event");
  assert.equal(timeline.events.length, 11);
  assert.equal(timeline.events.some((event) => event.ts === "not-a-date"), false);
});

test("history reader follows append, partial last line, truncation and file replacement", () => {
  const lines = [
    ev("2026-12-18T10:00:00.000Z", "run_started", {}),
    ev("2026-12-18T10:00:05.000Z", "task_picked", { tier: "T1" }),
    ev("2026-12-18T10:00:10.000Z", "attempt_started", { attempt: 1, phase: "WORKING" }),
  ];
  const root = setup({ events: `${lines.join("\n")}\n` });
  const reader = createHistoryReader(root, { maxEvents: 4 });
  assert.equal(reader.getTimeline("run-1", { now: NOW })?.events.length, 3);

  const next = ev("2026-12-18T10:00:20.000Z", "worker_finished", { exit: 0 });
  appendFileSync(join(root, ".scrum", "events.jsonl"), next.slice(0, 12));
  assert.equal(reader.getTimeline("run-1", { now: NOW })?.events.length, 3);
  appendFileSync(join(root, ".scrum", "events.jsonl"), `${next.slice(12)}\n`);
  const withFinished = reader.getTimeline("run-1", { now: NOW });
  assert.equal(withFinished?.events.length, 4);
  assert.equal(withFinished?.events.at(-1)?.type, "worker_finished");

  appendFileSync(join(root, ".scrum", "events.jsonl"), `${ev("2026-12-18T10:00:30.000Z", "verify_passed", { attempt: 1 })}\n`);
  const capped = reader.getTimeline("run-1", { now: NOW });
  assert.equal(capped?.events.length, 4);
  assert.equal(capped?.events[0]?.type, "task_picked");
  assert.ok(capped?.warnings.some((warning) => warning.includes("обрезана")));
  assert.equal(capped?.events.some((event) => event.type === "run_started"), false);

  writeFileSync(
    join(root, ".scrum", "events.jsonl"),
    `${ev("2026-12-18T11:00:00.000Z", "run_started", {})}\n${ev("2026-12-18T11:00:05.000Z", "task_picked", { tier: "T1" })}\n`,
  );
  const replaced = reader.getTimeline("run-1", { now: NOW });
  assert.equal(replaced?.events.length, 2);
  assert.equal(replaced?.events[0]?.ts, "2026-12-18T11:00:00.000Z");
  assert.equal(replaced?.warnings.some((warning) => warning.includes("обрезана")), false);
});

test("timeline redacts paths, control characters and secrets in details and lastError", () => {
  const root = setup({
    runs: {
      "run-1": baseRun("run-1", {
        status: "failed",
        phase: "VERIFYING",
        pr: null,
        lastError: "verify failed in /abs/secret/.worktrees/01.1-answer/src/a.ts\nwith token=supersecret and /etc/shadow",
      }),
    },
    events: [
      ev("2026-12-18T10:00:00.000Z", "run_started", {}),
      ev("2026-12-18T10:00:05.000Z", "task_picked", { tier: "T1" }),
      ev("2026-12-18T10:00:10.000Z", "attempt_started", { attempt: 1, phase: "WORKING" }),
      ev("2026-12-18T10:01:10.000Z", "worker_finished", { exit: 0 }),
      ev("2026-12-18T10:01:20.000Z", "verify_failed", {
        attempt: 1,
        reasons: ["verify exited with 1 at /abs/secret/.worktrees/01.1-answer/src/a.ts\n\u001b[31mboom\u001b[0m"],
      }),
    ].join("\n") + "\n",
  });
  const timeline = createHistoryReader(root).getTimeline("run-1", { now: NOW });
  assert.ok(timeline);
  const json = JSON.stringify(timeline);
  assert.equal(json.includes("/abs/secret"), false);
  assert.equal(json.includes("/etc/shadow"), false);
  assert.equal(json.includes("supersecret"), false);
  assert.equal(json.includes("\\u001b"), false);
  const verifyFailed = timeline.events.find((event) => event.type === "verify_failed");
  assert.match(verifyFailed?.detail ?? "", /a\.ts/);
  assert.match(verifyFailed?.detail ?? "", /boom/);
  assert.match(timeline.run.lastError ?? "", /<worktree>|\/a\.ts/);
  assert.match(timeline.run.lastError ?? "", /token=\*\*\*/);
});

test("history reader reparses a repaired partial tail and a larger rewritten file", () => {
  const base = [
    ev("2026-12-18T10:00:00.000Z", "run_started", {}),
    ev("2026-12-18T10:00:05.000Z", "task_picked", { tier: "T1" }),
  ];
  const partial = '{"ts":"2026-12-18T10:00:10.000Z","run":"run-1","type":"attempt_st';
  const root = setup({ events: `${base.join("\n")}\n${partial}` });
  const reader = createHistoryReader(root);
  assert.equal(reader.getTimeline("run-1", { now: NOW })?.events.length, 2);

  const repaired = [
    ...base,
    ev("2026-12-18T10:00:20.000Z", "attempt_started", { attempt: 1, phase: "WORKING", note: "much longer than the broken partial line so the file grows" }),
  ].join("\n") + "\n";
  writeFileSync(join(root, ".scrum", "events.jsonl"), repaired);
  const afterRepair = reader.getTimeline("run-1", { now: NOW });
  assert.equal(afterRepair?.events.length, 3);
  assert.equal(afterRepair?.events.at(-1)?.type, "attempt_started");

  const rewritten = [
    ev("2026-12-18T12:00:00.000Z", "run_started", {}),
    ev("2026-12-18T12:00:05.000Z", "task_picked", { tier: "T1" }),
    ev("2026-12-18T12:00:10.000Z", "attempt_started", { attempt: 1, phase: "WORKING" }),
    ev("2026-12-18T12:00:15.000Z", "worker_finished", { exit: 0 }),
  ].join("\n") + "\n";
  assert.ok(rewritten.length > repaired.length);
  writeFileSync(join(root, ".scrum", "events.jsonl"), rewritten);
  const afterRewrite = reader.getTimeline("run-1", { now: NOW });
  assert.equal(afterRewrite?.events.length, 4);
  assert.equal(afterRewrite?.events[0]?.ts, "2026-12-18T12:00:00.000Z");
  assert.equal(afterRewrite?.events.at(-1)?.type, "worker_finished");
  assert.equal(afterRewrite?.events.some((event) => event.ts.startsWith("2026-12-18T10:00")), false);
});

test("history warns about missing or malformed board, brief and run.json", () => {
  const noBoard = setup({
    board: false,
    events: `${ev("2026-12-18T10:00:00.000Z", "run_started", {})}\n`,
  });
  const noBoardIndex = createHistoryReader(noBoard).listRuns({ now: NOW });
  assert.ok(noBoardIndex.warnings.some((warning) => warning.includes("board.json")));
  assert.ok(createHistoryReader(noBoard).getTimeline("run-1", { now: NOW })?.warnings.some((warning) => warning.includes("board.json")));

  const badBoard = setup({ events: `${ev("2026-12-18T10:00:00.000Z", "run_started", {})}\n` });
  writeFileSync(join(badBoard, ".scrum", "board.json"), "{broken");
  assert.ok(createHistoryReader(badBoard).getTimeline("run-1", { now: NOW })?.warnings.some((warning) => warning.includes("board.json")));

  const badBrief = setup({ tier: "T2", events: `${ev("2026-12-18T10:00:00.000Z", "run_started", {})}\n` });
  writeFileSync(join(badBrief, ".scrum", "sprints", "01", "tasks", "01.1", "brief.md"), "{broken");
  const badBriefTimeline = createHistoryReader(badBrief).getTimeline("run-1", { now: NOW });
  assert.equal(badBriefTimeline?.run.taskTier, null);
  assert.ok(badBriefTimeline?.warnings.some((warning) => warning.includes("brief.md")));

  const noRunJson = setup({
    events: [
      ev("2026-12-18T10:00:00.000Z", "run_started", {}),
      ev("2026-12-18T10:05:00.000Z", "run_finished", {}),
    ].join("\n") + "\n",
  });
  rmSync(join(noRunJson, ".scrum", "runs", "run-1", "run.json"));
  const noRunTimeline = createHistoryReader(noRunJson).getTimeline("run-1", { now: NOW });
  assert.ok(noRunTimeline);
  assert.equal(noRunTimeline.events.length, 2);
  assert.equal(noRunTimeline.run.status, "finished");
  assert.ok(noRunTimeline.warnings.some((warning) => warning.includes("run.json")));
  const noRunIndex = createHistoryReader(noRunJson).listRuns({ now: NOW });
  assert.ok(noRunIndex.warnings.some((warning) => warning.includes("run.json")));
});

test("run without events degrades to a run bar and warning", () => {
  const root = setup({ runs: { "run-1": baseRun("run-1", { status: "running", taskId: null }) }, events: "" });
  const timeline = createHistoryReader(root).getTimeline("run-1", { now: NOW });
  assert.ok(timeline);
  assert.equal(timeline.events.length, 0);
  assert.equal(timeline.segments.length, 1);
  assert.equal(timeline.segments[0]?.lane, "run");
  assert.equal(timeline.current?.lane, "run");
  assert.ok(timeline.warnings.length > 0);
});
