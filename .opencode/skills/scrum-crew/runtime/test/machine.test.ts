import test from "node:test";
import assert from "node:assert/strict";
import {
  TASK_TRANSITIONS,
  assertTransition,
  canTransition,
  phaseToState,
  type TaskState,
} from "../src/machine.ts";

const ALLOWED: [TaskState, TaskState][] = [
  ["READY", "PREPARING"],
  ["READY", "DEFERRED"],
  ["PREPARING", "WORKING"],
  ["WORKING", "VERIFYING"],
  ["WORKING", "FIXING"],
  ["VERIFYING", "REVIEWING"],
  ["VERIFYING", "FIXING"],
  ["REVIEWING", "FIXING"],
  ["REVIEWING", "MERGING"],
  ["FIXING", "VERIFYING"],
  ["FIXING", "FIXING"],
  ["MERGING", "DONE"],
  ["MERGING", "FIXING"],
  ["PAUSED", "REVIEWING"],
  ["BLOCKED", "READY"],
  ["ESCALATED", "READY"],
  ["DEFERRED", "READY"],
];

test("state machine transition table allows the task lifecycle", () => {
  for (const [from, to] of ALLOWED) {
    assert.equal(canTransition(from, to), true, `${from} -> ${to} should be allowed`);
    assert.doesNotThrow(() => assertTransition(from, to));
  }
  assert.deepEqual(TASK_TRANSITIONS.DONE, []);
  assert.deepEqual(TASK_TRANSITIONS.FAILED, []);
});

test("state machine rejects skipped and terminal transitions", () => {
  const forbidden: [TaskState, TaskState][] = [
    ["READY", "DONE"],
    ["READY", "MERGING"],
    ["PREPARING", "REVIEWING"],
    ["WORKING", "DONE"],
    ["VERIFYING", "MERGING"],
    ["REVIEWING", "DONE"],
    ["DONE", "READY"],
    ["FAILED", "WORKING"],
    ["MERGING", "MERGING"],
  ];
  for (const [from, to] of forbidden) {
    assert.equal(canTransition(from, to), false, `${from} -> ${to} should be rejected`);
    assert.throws(() => assertTransition(from, to), /invalid task transition/);
  }
  assert.equal(canTransition("UNKNOWN" as TaskState, "READY"), false);
  assert.equal(canTransition("READY", "UNKNOWN" as TaskState), false);
});

test("phases map to the same named task states", () => {
  assert.equal(phaseToState("PREPARING"), "PREPARING");
  assert.equal(phaseToState("WORKING"), "WORKING");
  assert.equal(phaseToState("VERIFYING"), "VERIFYING");
  assert.equal(phaseToState("REVIEWING"), "REVIEWING");
  assert.equal(phaseToState("FIXING"), "FIXING");
  assert.equal(phaseToState("MERGING"), "MERGING");
});
