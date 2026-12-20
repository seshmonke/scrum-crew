import type { AgentRunner } from "./adapters.ts";
import type { GitHubClient } from "./github.ts";
import type { Store } from "./store.ts";
import type { BoardFile, BoardTask, BriefMeta, LoopConfig, ReviewMeta, RunState, StateFile, Usage } from "./types.ts";
import type { ReviewScopePlan } from "./review-scope.ts";

export const EXIT = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  VALIDATION: 3,
  PAUSED: 4,
  STOPPED: 5,
  BUDGET: 6,
  LOCKED: 7,
} as const;

export interface LoopOptions {
  sprint: number;
  taskId?: string;
  maxTasks?: number;
  resumeRunId?: string;
  resumeReason?: string;
  resumeSource?: string;
}

export interface LoopContext {
  store: Store;
  root: string;
  config: LoopConfig;
  runner: AgentRunner;
  gh: GitHubClient | null;
  run: RunState;
  state: StateFile;
  board: BoardFile;
  task: BoardTask | null;
  brief: BriefMeta | null;
  requestedTask?: string;
  replayingStep?: boolean;
  lastReviewMeta?: ReviewMeta;
  lastReview?: {
    meta: ReviewMeta;
    plan: ReviewScopePlan;
    reviewer: string;
    model: string | null;
    security: boolean;
    durationMs: number;
    usage: Usage | null;
  };
}
