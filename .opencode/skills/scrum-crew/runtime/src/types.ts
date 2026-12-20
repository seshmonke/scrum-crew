export type Tier = "T0" | "T1" | "T2";

export interface LoopConfig {
  schema: 1;
  commands: {
    verify: string | null;
    verifyT0: string | null;
    setup: string[];
    redProbe: string | null;
  };
  limits: {
    maxAttempts: number;
    maxReviewRounds: number;
    maxTaskMinutes: number;
    commandTimeoutMinutes: number;
    maxTaskTokens: number | null;
    maxRunTokens: number | null;
    maxTaskCostUsd: number | null;
    maxRunCostUsd: number | null;
    pauseAtBudgetRatio: number;
    maxCiRedCycles: number;
  };
  wip: {
    limit: number;
    ceiling: number;
  };
  onLimit: "pause" | "defer";
  review: {
    rereviewScope: "delta" | "full";
    fullRereviewThresholdLines: number;
  };
  agent: {
    adapter: "opencode" | "fake";
    opencode: {
      binary: string;
      mode: "run";
      workerAgent: string;
      reviewerAgent: string;
      securityReviewerAgent: string;
      workerModel: string | null;
      reviewerModel: string | null;
      securityReviewerModel: string | null;
    };
    fake: {
      scenarioFile: string | null;
    };
  };
  git: {
    baseBranch: string;
    branchPrefix: string;
    worktreeDir: string;
    remote: string | null;
  };
  github: {
    enabled: boolean;
    binary: string;
    mergeStrategy: "squash";
    waitChecks: boolean;
    checkTimeoutMinutes: number;
    checkPollSeconds: number;
    reviewedLabel: string;
  };
  openspec: {
    enabled: "auto" | true | false;
    binary: string;
  };
  gates: {
    maxPrAdditions: number;
    sizePolicy: {
      include: string[];
      exclude: string[];
    };
    preflight: {
      schemaPaths: string[];
      backlogPath: string;
    };
    protectedPaths: string[];
    testPathPatterns: string[];
    redEvidenceTiers: Tier[];
    securityReviewTiers: Tier[];
    redProbeExpectedPattern: string | null;
  };
}

export interface StateFile {
  schema: 1;
  phase: string;
  sprint: number | null;
  cycle: number;
  updated_at: string;
  stop: boolean;
  human_gate: string | string[] | null;
  notes: string;
  active_run?: string | null;
  last_run?: string | null;
}

export interface BoardTask {
  id: string;
  title: string;
  status: string;
  sprint: number;
  owner?: string;
  brief: string;
  depends_on?: string[];
  pr?: number | null;
  branch?: string | null;
  reason?: string | null;
  updated_at?: string;
  [key: string]: unknown;
}

export interface BoardFile {
  schema: 1;
  updated_at: string;
  tasks: BoardTask[];
}

export interface BudgetFile {
  schema: 1;
  updated_at?: string;
  sprint_limit_usd: number | null;
  sprint_limit_tokens: number | null;
  spent_usd: number;
  spent_tokens: number;
  by_role: Record<string, unknown>;
  by_task?: Record<string, unknown>;
  policy: {
    soft_stop_at: number;
    finish_only_at: number;
    hard_stop_at: number;
  };
  run?: string;
  usage_missing?: boolean;
}

export interface Usage {
  tokens: number | null;
  costUsd: number | null;
}

export interface BriefMeta {
  task: string;
  sprint: number;
  slug: string;
  tier: Tier;
  change: string;
  owns: string[];
  human_gates: string[];
  role?: string;
  skills?: string[];
}

export type TaskPhase =
  | "PREPARING"
  | "WORKING"
  | "VERIFYING"
  | "REVIEWING"
  | "FIXING"
  | "MERGING";

export interface QuestionState {
  id: string;
  answered?: boolean;
  answer?: string;
}

export interface MergeIntent {
  kind: "github" | "local";
  taskId: string;
  head: string;
  baseBefore: string;
  branch: string;
  pr: number | null;
  title: string;
  status: "pending" | "merged";
  commit?: string | null;
  reviewHead?: string | null;
}

export interface RunState {
  schema: 1;
  id: string;
  sprint: number;
  status: "running" | "paused" | "escalated" | "stopped" | "finished" | "failed";
  createdAt: string;
  updatedAt: string;
  baseRef: string;
  baseSha: string | null;
  taskId: string | null;
  phase: TaskPhase | null;
  attempt: number;
  reviewRound: number;
  ciRedCycles: number;
  workerSession: string | null;
  reviewerSession: string | null;
  securitySession: string | null;
  currentStep: { name: string; key: string; startedAt: string } | null;
  pause: { reason: string; taskId?: string; questionId?: string; gates?: string[] } | null;
  usage: {
    tokens: number | null;
    costUsd: number | null;
    taskTokens: number | null;
    taskCostUsd: number | null;
    byTask: Record<string, Usage>;
    byRole?: Record<string, Usage>;
    sessions?: Record<string, Usage>;
    usageMissing: boolean;
  };
  processedTasks: string[];
  stopReason: string | null;
  lastError: string | null;
  pendingAnswer: QuestionState | null;
  resumeAfterQuestion: boolean;
  maxTasks: number | null;
  taskStartedAt: string | null;
  taskActiveMs?: number;
  taskActiveSince?: string | null;
  extensions?: {
    attempts: number;
    reviewRounds: number;
    ciRedCycles: number;
    windows: number;
  };
  pr: number | null;
  branch: string | null;
  worktree: string | null;
  configHash: string;
  merge?: MergeIntent | null;
  briefHash?: string | null;
}

export interface RunCliOptions {
  sprint: number;
  taskId?: string;
  maxTasks?: number;
  dryRun?: boolean;
  resumeRunId?: string;
  resumeReason?: string;
  resumeSource?: string;
}

export interface EventRecord {
  ts: string;
  run: string | null;
  task: string | null;
  type: string;
  actor: "runtime";
  data: Record<string, unknown>;
}

export interface ReviewFinding {
  severity: "P0" | "P1" | "P2" | "P3";
  file: string;
  finding: string;
}

export interface ReviewMeta {
  task: string;
  verdict: "APPROVE" | "REQUEST_CHANGES";
  pr: number | null;
  round: number;
  reviewer: string;
  head: string | null;
  blocking: ReviewFinding[];
}

export interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  stopped: boolean;
  signal: string | null;
  error: string | null;
}
