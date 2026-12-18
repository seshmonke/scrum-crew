import { defaultConfig } from "../../src/config.ts";
import type { LoopConfig, RunState } from "../../src/types.ts";

export function buildRun(id: string): RunState {
  return {
    schema: 1,
    id,
    sprint: 1,
    status: "running",
    createdAt: "2026-12-18T00:00:00Z",
    updatedAt: "2026-12-18T00:00:00Z",
    baseRef: "main",
    baseSha: null,
    taskId: null,
    phase: null,
    attempt: 0,
    reviewRound: 0,
    ciRedCycles: 0,
    workerSession: null,
    reviewerSession: null,
    securitySession: null,
    currentStep: null,
    pause: null,
    usage: {
      tokens: null,
      costUsd: null,
      taskTokens: null,
      taskCostUsd: null,
      byTask: {},
      usageMissing: false,
    },
    processedTasks: [],
    stopReason: null,
    lastError: null,
    pendingAnswer: null,
    resumeAfterQuestion: false,
    maxTasks: null,
    taskStartedAt: null,
    pr: null,
    branch: null,
    worktree: null,
    configHash: "hash",
  };
}

export function testConfig(): LoopConfig {
  const config = defaultConfig();
  config.commands.verify = "true";
  return config;
}
