import type { TaskPhase } from "./types.ts";

export type TaskState =
  | "READY"
  | "PREPARING"
  | "WORKING"
  | "VERIFYING"
  | "REVIEWING"
  | "FIXING"
  | "MERGING"
  | "DONE"
  | "BLOCKED"
  | "FAILED"
  | "ESCALATED"
  | "DEFERRED"
  | "PAUSED";

export const TASK_TRANSITIONS: Record<TaskState, TaskState[]> = {
  READY: ["PREPARING", "PAUSED", "DEFERRED", "BLOCKED"],
  PREPARING: ["WORKING", "PAUSED", "ESCALATED", "FAILED"],
  WORKING: ["VERIFYING", "FIXING", "PAUSED", "ESCALATED", "FAILED"],
  VERIFYING: ["REVIEWING", "FIXING", "PAUSED", "ESCALATED", "FAILED"],
  REVIEWING: ["FIXING", "MERGING", "PAUSED", "ESCALATED", "DEFERRED", "FAILED"],
  FIXING: ["VERIFYING", "FIXING", "PAUSED", "ESCALATED", "DEFERRED", "FAILED"],
  MERGING: ["DONE", "FIXING", "PAUSED", "ESCALATED", "FAILED"],
  DONE: [],
  BLOCKED: ["READY", "DEFERRED"],
  FAILED: [],
  ESCALATED: ["READY"],
  DEFERRED: ["READY"],
  PAUSED: ["READY", "PREPARING", "WORKING", "VERIFYING", "REVIEWING", "FIXING", "MERGING", "ESCALATED"],
};

const VALID_STATES = new Set(Object.keys(TASK_TRANSITIONS));

export function canTransition(from: TaskState, to: TaskState): boolean {
  if (!VALID_STATES.has(from) || !VALID_STATES.has(to)) return false;
  return TASK_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertTransition(from: TaskState, to: TaskState): void {
  if (!canTransition(from, to)) {
    throw new Error(`invalid task transition: ${from} -> ${to}`);
  }
}

export function phaseToState(phase: TaskPhase): TaskState {
  return phase;
}
