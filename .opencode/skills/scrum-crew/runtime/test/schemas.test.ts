import test from "node:test";
import assert from "node:assert/strict";
import {
  validateBoardValue,
  validateBudgetValue,
  validateEventsText,
  validateStateValue,
} from "../src/schemas.ts";

test("state schema accepts legacy-compatible state and rejects malformed fields", () => {
  const state = {
    schema: 1,
    phase: "BUILDING",
    sprint: 1,
    cycle: 0,
    updated_at: "2026-12-18T00:00:00Z",
    stop: false,
    human_gate: null,
    notes: "",
  };
  assert.deepEqual(validateStateValue(state), []);
  assert.deepEqual(validateStateValue({ ...state, active_run: "run-1", human_gate: ["concept"] }), []);
  assert.ok(validateStateValue({ ...state, schema: 2 }).length > 0);
  assert.ok(validateStateValue({ ...state, phase: "" }).length > 0);
  assert.ok(validateStateValue({ ...state, sprint: 0 }).length > 0);
  assert.ok(validateStateValue({ ...state, cycle: -1 }).length > 0);
  assert.ok(validateStateValue({ ...state, stop: "no" }).length > 0);
  assert.ok(validateStateValue({ ...state, human_gate: 5 }).length > 0);
  assert.ok(validateStateValue({ ...state, active_run: 5 }).length > 0);
  assert.ok(validateStateValue(null).length > 0);
});

test("board schema accepts tasks and rejects duplicates or bad fields", () => {
  const board = {
    schema: 1,
    updated_at: "2026-12-18T00:00:00Z",
    tasks: [
      {
        id: "01.1",
        title: "Task",
        status: "ready",
        sprint: 1,
        brief: "sprints/01/tasks/01.1/brief.md",
        depends_on: [],
        pr: null,
      },
    ],
  };
  assert.deepEqual(validateBoardValue(board), []);
  assert.ok(validateBoardValue({ ...board, tasks: [...board.tasks, ...board.tasks] }).some((e) => e.includes("duplicates")));
  assert.ok(validateBoardValue({ ...board, tasks: [{ ...board.tasks[0], pr: 0 }] }).some((e) => e.includes("pr")));
  assert.ok(validateBoardValue({ ...board, tasks: [{ ...board.tasks[0], depends_on: "x" }] }).some((e) => e.includes("depends_on")));
  assert.ok(validateBoardValue({ ...board, tasks: [{ ...board.tasks[0], sprint: 0 }] }).some((e) => e.includes("sprint")));
  assert.ok(validateBoardValue({ ...board, tasks: "no" }).length > 0);
  assert.ok(validateBoardValue({ ...board, updated_at: 5 }).length > 0);
});

test("budget schema validates limits, spend and policy", () => {
  const budget = {
    schema: 1,
    sprint_limit_usd: null,
    sprint_limit_tokens: null,
    spent_usd: 0,
    spent_tokens: 0,
    by_role: {},
    policy: { soft_stop_at: 0.7, finish_only_at: 0.9, hard_stop_at: 1 },
  };
  assert.deepEqual(validateBudgetValue(budget), []);
  assert.ok(validateBudgetValue({ ...budget, spent_usd: -1 }).length > 0);
  assert.ok(validateBudgetValue({ ...budget, spent_tokens: -1 }).length > 0);
  assert.ok(validateBudgetValue({ ...budget, sprint_limit_usd: "x" }).length > 0);
  assert.ok(validateBudgetValue({ ...budget, by_role: [] }).length > 0);
  assert.ok(validateBudgetValue({ ...budget, policy: { soft_stop_at: 0.7 } }).length > 0);
  assert.ok(validateBudgetValue([]).length > 0);
});

test("events schema accepts legacy and runtime events and reports corrupt lines", () => {
  assert.deepEqual(validateEventsText(""), []);
  assert.deepEqual(
    validateEventsText(
      [
        JSON.stringify({ ts: "2026-12-18T00:00:00Z", type: "merge", task: "01.1", pr: 1 }),
        JSON.stringify({
          ts: "2026-12-18T00:00:01Z",
          run: "run-1",
          task: null,
          type: "run_started",
          actor: "runtime",
          data: {},
        }),
      ].join("\n") + "\n",
    ),
    [],
  );
  assert.ok(validateEventsText("{not json\n").some((e) => e.includes("invalid JSON")));
  assert.ok(validateEventsText("{}\n").some((e) => e.includes("requires string")));
  assert.ok(
    validateEventsText(`${JSON.stringify({ ts: "t", type: "x", actor: "agent" })}\n`).some((e) =>
      e.includes("actor must be runtime"),
    ),
  );
  assert.ok(
    validateEventsText(`${JSON.stringify({ ts: "t", type: "x", data: [] })}\n`).some((e) => e.includes("data must")),
  );
  assert.ok(validateEventsText("\n\n").some((e) => e.includes("empty line")));
});

test("events schema validates new review telemetry fields while accepting legacy events", () => {
  const head = "a".repeat(40);
  const valid = {
    ts: "2026-12-18T00:00:00Z",
    run: "run-1",
    task: "01.1",
    type: "review_verdict",
    actor: "runtime",
    data: {
      verdict: "APPROVE",
      round: 1,
      head,
      scope: "delta",
      previousHead: head,
      deltaLines: 12,
      blocking: 0,
      severity: { P0: 0, P1: 0, P2: 0, P3: 0 },
      durationMs: 100,
      usage: { tokens: 10, costUsd: 0.001 },
    },
  };
  assert.deepEqual(validateEventsText(`${JSON.stringify(valid)}\n`), []);
  assert.deepEqual(
    validateEventsText(`${JSON.stringify({ ts: "t", run: "r", task: "01.1", type: "review_verdict", data: { verdict: "APPROVE", blocking: 0 } })}\n`),
    [],
  );
  for (const broken of [
    { ...valid, data: { ...valid.data, head: "abc" } },
    { ...valid, data: { ...valid.data, scope: "partial" } },
    { ...valid, data: { ...valid.data, blocking: -1 } },
    { ...valid, data: { ...valid.data, severity: { P0: 1 } } },
    { ...valid, data: { ...valid.data, usage: [] } },
  ]) {
    assert.ok(validateEventsText(`${JSON.stringify(broken)}\n`).length > 0);
  }
});
