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
