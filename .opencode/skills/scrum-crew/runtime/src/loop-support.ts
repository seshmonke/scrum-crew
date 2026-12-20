import { existsSync, readdirSync, readFileSync, rmdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AgentRunRequest, AgentRunResult } from "./adapters.ts";
import type { Store } from "./store.ts";
import type { BoardTask, LoopConfig, RunState, TaskPhase, Usage } from "./types.ts";
import type { LoopContext } from "./loop-context.ts";
import { EXIT } from "./loop-context.ts";
import { configHash } from "./config.ts";
import { assertTransition } from "./machine.ts";
import {
  deleteBranch,
  listWorktrees,
  localBranchExists,
  stagedNames,
  worktreeRemove,
} from "./git.ts";
import { findPublicViolations, isForbiddenPublicPath, SKIP_CONTENT_FILES } from "./public-rules.ts";
import { errorMessage, nowIso, padSprint, readTextIfExists, sha256 } from "./util.ts";

export function shouldStopFile(store: Store): () => boolean {
  return () => existsSync(join(store.scrumDir, "STOP"));
}

export function pendingStopRequest(ctx: LoopContext): { reason: string; source: string } | null {
  if (existsSync(join(ctx.store.scrumDir, "STOP"))) {
    return { reason: "STOP file", source: "file" };
  }
  const request = join(ctx.store.runDir(ctx.run.id), "stop.request");
  if (existsSync(request)) {
    return { reason: `soft stop: ${readTextIfExists(request)?.trim() || "soft stop"}`, source: "stop-command" };
  }
  return null;
}

export function emptyUsage(): Usage {
  return { tokens: null, costUsd: null };
}

export function addNullable(current: number | null, value: number | null | undefined): number | null {
  if (value === null || value === undefined) return current;
  return (current ?? 0) + value;
}

export function emptyExtensions() {
  return { attempts: 0, reviewRounds: 0, ciRedCycles: 0, windows: 0 };
}

export function ensureRunCompat(run: RunState): void {
  if (typeof run.taskActiveMs !== "number" || !Number.isFinite(run.taskActiveMs)) run.taskActiveMs = 0;
  if (run.taskActiveSince === undefined) run.taskActiveSince = null;
  run.extensions ??= emptyExtensions();
  run.merge ??= null;
  run.briefHash ??= null;
  run.usage.byRole ??= {};
  run.usage.sessions ??= {};
}

export function briefIntegrityIssue(ctx: LoopContext): string | null {
  if (!ctx.run.worktree || !ctx.run.taskId) return null;
  const durablePath = join(ctx.store.taskDir(ctx.run.sprint, ctx.run.taskId), "brief.md");
  const worktreePath = join(ctx.store.worktreeTaskDir(ctx.run.worktree, ctx.run.sprint, ctx.run.taskId), "brief.md");
  if (!existsSync(durablePath) || !existsSync(worktreePath)) {
    return "brief.md is missing from durable or worktree task directory";
  }
  const durableHash = sha256(readFileSync(durablePath, "utf8"));
  const worktreeHash = sha256(readFileSync(worktreePath, "utf8"));
  if (!ctx.run.briefHash) ctx.run.briefHash = durableHash;
  if (durableHash !== ctx.run.briefHash) return "durable brief.md was modified during the run";
  if (worktreeHash !== ctx.run.briefHash) return "brief.md was modified in the task worktree";
  return null;
}

export function freezeActiveTime(run: RunState, now = Date.now()): void {
  ensureRunCompat(run);
  if (!run.taskActiveSince) return;
  const started = Date.parse(run.taskActiveSince);
  if (Number.isFinite(started)) {
    run.taskActiveMs = (run.taskActiveMs ?? 0) + Math.max(0, now - started);
  }
  run.taskActiveSince = null;
}

export function activeTaskMs(run: RunState, now = Date.now()): number {
  ensureRunCompat(run);
  const since = run.taskActiveSince ? Date.parse(run.taskActiveSince) : Number.NaN;
  return (run.taskActiveMs ?? 0) + (Number.isFinite(since) ? Math.max(0, now - since) : 0);
}

export function effectiveLimit(ctx: LoopContext, key: "attempts" | "reviewRounds" | "ciRedCycles"): number {
  ensureRunCompat(ctx.run);
  const base = key === "attempts"
    ? ctx.config.limits.maxAttempts
    : key === "reviewRounds"
      ? ctx.config.limits.maxReviewRounds
      : ctx.config.limits.maxCiRedCycles;
  return base + (ctx.run.extensions?.[key] ?? 0);
}

export function newRunState(id: string, sprint: number, config: LoopConfig, maxTasks: number | null): RunState {
  const baseRef = config.git.remote ? `${config.git.remote}/${config.git.baseBranch}` : config.git.baseBranch;
  return {
    schema: 1,
    id,
    sprint,
    status: "running",
    createdAt: nowIso(),
    updatedAt: nowIso(),
    baseRef,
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
      byRole: {},
      sessions: {},
      usageMissing: false,
    },
    processedTasks: [],
    stopReason: null,
    lastError: null,
    pendingAnswer: null,
    resumeAfterQuestion: false,
    maxTasks,
    taskStartedAt: null,
    taskActiveMs: 0,
    taskActiveSince: null,
    extensions: emptyExtensions(),
    pr: null,
    branch: null,
    worktree: null,
    configHash: configHash(config),
    merge: null,
    briefHash: null,
  };
}

export async function checkStagedPublicRules(worktree: string): Promise<string[]> {
  const reasons: string[] = [];
  for (const path of await stagedNames(worktree)) {
    if (isForbiddenPublicPath(path)) {
      reasons.push(`${path}: forbidden path`);
      continue;
    }
    if (SKIP_CONTENT_FILES.has(path)) continue;
    const full = join(worktree, path);
    if (!existsSync(full)) continue;
    let text: string;
    try {
      text = readFileSync(full, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\0")) continue;
    for (const violation of findPublicViolations(text)) {
      reasons.push(`${path}:${violation.line}: ${violation.label}`);
    }
  }
  return reasons;
}

export function makeRunId(): string {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const random = Math.random().toString(16).slice(2, 8).padEnd(6, "0");
  return `run-${stamp}-${random}`;
}

export function persist(ctx: LoopContext): void {
  ctx.run.updatedAt = nowIso();
  const terminal = ctx.run.status === "finished" || ctx.run.status === "escalated" || ctx.run.status === "failed";
  ctx.state.updated_at = nowIso();
  ctx.state.sprint = ctx.run.sprint;
  ctx.state.phase = ctx.state.phase === "INIT" ? "BUILDING" : ctx.state.phase;
  ctx.state.stop = ctx.run.status === "stopped";
  ctx.state.active_run = terminal ? null : ctx.run.id;
  ctx.state.last_run = ctx.run.id;
  ctx.state.human_gate = ctx.run.status === "paused" && ctx.run.pause?.gates ? ctx.run.pause.gates : null;
  ctx.store.writeBoard(ctx.board);
  ctx.store.writeState(ctx.state);
  ctx.store.writeRunState(ctx.run);
  ctx.store.writeBudgetFromRun(ctx.run, ctx.config);
  ctx.store.updateMap(ctx.state, ctx.board);
}

export function event(ctx: LoopContext, type: string, data: Record<string, unknown> = {}, taskId?: string | null): void {
  ctx.store.appendEvent({
    run: ctx.run.id,
    task: taskId === undefined ? ctx.run.taskId : taskId,
    type,
    data,
  });
}

export function updateTask(ctx: LoopContext, taskId: string, patch: Partial<BoardTask>): void {
  ctx.store.updateBoardTask(ctx.board, taskId, patch);
}

export function setPhase(ctx: LoopContext, phase: TaskPhase | null): void {
  if (ctx.run.phase && phase) {
    assertTransition(ctx.run.phase, phase);
  }
  ctx.run.phase = phase;
  ctx.run.currentStep = null;
}

export function addUsage(ctx: LoopContext, result: AgentRunResult, role: string): void {
  if (!result.usage) {
    if (!ctx.run.usage.usageMissing) {
      ctx.run.usage.usageMissing = true;
      event(ctx, "budget_warning", {
        reason: "usage_unavailable",
        role,
        message: result.usageWarning ?? "adapter returned no usage",
      });
    }
    return;
  }
  if (result.sessionId && result.sessionUsage && result.usageSource !== "fake") {
    const sessions = ctx.run.usage.sessions ?? (ctx.run.usage.sessions = {});
    sessions[result.sessionId] = result.sessionUsage;
  }
  ctx.run.usage.tokens = addNullable(ctx.run.usage.tokens, result.usage.tokens);
  ctx.run.usage.costUsd = addNullable(ctx.run.usage.costUsd, result.usage.costUsd);
  ctx.run.usage.taskTokens = addNullable(ctx.run.usage.taskTokens, result.usage.tokens);
  ctx.run.usage.taskCostUsd = addNullable(ctx.run.usage.taskCostUsd, result.usage.costUsd);
  const byRole = ctx.run.usage.byRole ?? (ctx.run.usage.byRole = {});
  const previousRole = byRole[role] ?? emptyUsage();
  byRole[role] = {
    tokens: addNullable(previousRole.tokens, result.usage.tokens),
    costUsd: addNullable(previousRole.costUsd, result.usage.costUsd),
  };
  if (ctx.run.taskId) {
    const previous = ctx.run.usage.byTask[ctx.run.taskId] ?? emptyUsage();
    ctx.run.usage.byTask[ctx.run.taskId] = {
      tokens: addNullable(previous.tokens, result.usage.tokens),
      costUsd: addNullable(previous.costUsd, result.usage.costUsd),
    };
  }
  if (result.usageWarning) {
    event(ctx, "budget_warning", { reason: "usage_source", role, message: result.usageWarning });
  }
}

export function budgetThresholdExceeded(ctx: LoopContext): string | null {
  const limits = ctx.config.limits;
  const ratio = limits.pauseAtBudgetRatio;
  let budget: { sprint_limit_usd: number | null; sprint_limit_tokens: number | null } | null = null;
  try {
    budget = ctx.store.readBudget();
  } catch {
    budget = null;
  }
  const checks: [string, number | null, number | null][] = [
    ["run tokens", ctx.run.usage.tokens, limits.maxRunTokens],
    ["run cost", ctx.run.usage.costUsd, limits.maxRunCostUsd],
    ["task tokens", ctx.run.usage.taskTokens, limits.maxTaskTokens],
    ["task cost", ctx.run.usage.taskCostUsd, limits.maxTaskCostUsd],
    ["sprint tokens", ctx.run.usage.tokens, budget?.sprint_limit_tokens ?? null],
    ["sprint cost", ctx.run.usage.costUsd, budget?.sprint_limit_usd ?? null],
  ];
  for (const [name, used, limit] of checks) {
    if (limit === null) continue;
    if (limit === 0) return `${name} limit is 0 (spending disabled)`;
    if (used !== null && used >= limit * ratio) {
      return `${name} reached ${used} of ${limit} (threshold ${Math.round(ratio * 100)}%)`;
    }
  }
  return null;
}

export async function stopRun(ctx: LoopContext, reason: string, source: string): Promise<number> {
  freezeActiveTime(ctx.run);
  ctx.run.status = "stopped";
  ctx.run.stopReason = reason;
  ctx.run.pause = { reason: "stopped", taskId: ctx.run.taskId ?? undefined };
  event(ctx, "stop_requested", { source, reason });
  event(ctx, "run_stopped", { reason });
  persist(ctx);
  return EXIT.STOPPED;
}

export async function pauseRun(
  ctx: LoopContext,
  reason: string,
  details: Record<string, unknown> = {},
  exitCode: number = EXIT.PAUSED,
): Promise<number> {
  freezeActiveTime(ctx.run);
  ctx.run.status = "paused";
  ctx.run.pause = {
    reason,
    taskId: ctx.run.taskId ?? undefined,
    questionId: typeof details.questionId === "string" ? details.questionId : undefined,
    gates: Array.isArray(details.gates) ? (details.gates as string[]) : undefined,
  };
  ctx.run.currentStep = null;
  event(ctx, "paused", { reason, ...details });
  persist(ctx);
  return exitCode;
}

export async function finishRun(ctx: LoopContext): Promise<number> {
  freezeActiveTime(ctx.run);
  ctx.run.status = "finished";
  ctx.run.pause = null;
  ctx.run.currentStep = null;
  ctx.run.taskId = null;
  ctx.run.phase = null;
  event(ctx, "run_finished", { processed: ctx.run.processedTasks });
  persist(ctx);
  return EXIT.OK;
}

export async function escalateRun(ctx: LoopContext, message: string): Promise<number> {
  freezeActiveTime(ctx.run);
  ctx.run.status = "escalated";
  ctx.run.lastError = message;
  ctx.run.pause = { reason: "error", taskId: ctx.run.taskId ?? undefined };
  ctx.run.currentStep = null;
  if (ctx.run.taskId) {
    updateTask(ctx, ctx.run.taskId, { status: "blocked", reason: message });
  }
  event(ctx, "escalated", { reason: message });
  persist(ctx);
  return EXIT.PAUSED;
}

export async function cleanupWorktree(ctx: LoopContext, force = false): Promise<void> {
  const worktree = ctx.run.worktree;
  const branch = ctx.run.branch;
  if (worktree) {
    try {
      const list = await listWorktrees(ctx.root);
      if (list.some((entry) => resolve(entry.path) === resolve(worktree))) {
        await worktreeRemove(ctx.root, worktree, force);
      }
    } catch (error) {
      event(ctx, "cleanup_failed", { worktree, error: errorMessage(error) });
    }
  }
  if (branch) {
    try {
      if (await localBranchExists(ctx.root, branch)) await deleteBranch(ctx.root, branch);
    } catch (error) {
      event(ctx, "cleanup_failed", { branch, error: errorMessage(error) });
    }
  }
  try {
    rmdirSync(resolve(ctx.root, ctx.config.git.worktreeDir));
  } catch {
    // Directory is missing or still contains another worktree.
  }
}

export function resetTaskState(ctx: LoopContext): void {
  ctx.run.taskId = null;
  ctx.run.phase = null;
  ctx.run.attempt = 0;
  ctx.run.reviewRound = 0;
  ctx.run.ciRedCycles = 0;
  ctx.run.workerSession = null;
  ctx.run.reviewerSession = null;
  ctx.run.securitySession = null;
  ctx.run.currentStep = null;
  ctx.run.worktree = null;
  ctx.run.branch = null;
  ctx.run.baseSha = null;
  ctx.run.pr = null;
  ctx.run.merge = null;
  ctx.run.briefHash = null;
  ctx.run.taskStartedAt = null;
  ctx.run.taskActiveMs = 0;
  ctx.run.taskActiveSince = null;
  ctx.run.extensions = emptyExtensions();
  ctx.run.lastError = null;
  ctx.run.pendingAnswer = null;
  ctx.run.resumeAfterQuestion = false;
  ctx.run.usage.taskTokens = null;
  ctx.run.usage.taskCostUsd = null;
  ctx.task = null;
  ctx.brief = null;
}

export async function handleLimit(ctx: LoopContext, reason: string): Promise<number | null> {
  event(ctx, "limit_reached", { reason, policy: ctx.config.onLimit });
  if (ctx.config.onLimit === "defer" && ctx.run.taskId) {
    const taskId = ctx.run.taskId;
    updateTask(ctx, taskId, { status: "deferred", reason });
    event(ctx, "deferred", { reason }, taskId);
    await cleanupWorktree(ctx, true);
    if (!ctx.run.processedTasks.includes(taskId)) ctx.run.processedTasks.push(taskId);
    resetTaskState(ctx);
    persist(ctx);
    return null;
  }
  return pauseRun(ctx, reason);
}

export function approvalForTask(store: Store, taskId: string): Set<string> {
  const path = store.approvalPath(taskId);
  if (!existsSync(path)) return new Set();
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as { task?: string; gates?: unknown };
    if (data.task !== taskId || !Array.isArray(data.gates)) return new Set();
    return new Set(data.gates.filter((gate): gate is string => typeof gate === "string"));
  } catch {
    return new Set();
  }
}

export function existingReviewRound(store: Store, sprint: number, taskId: string): number {
  const dir = join(store.scrumDir, "reviews");
  if (!existsSync(dir)) return 0;
  const prefix = `${padSprint(sprint)}-${taskId}-r`;
  let max = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.startsWith(prefix) || !entry.name.endsWith(".md")) continue;
    const round = Number.parseInt(entry.name.slice(prefix.length, -3), 10);
    if (Number.isInteger(round) && round > max) max = round;
  }
  return max;
}

export async function runAgent(ctx: LoopContext, request: Omit<AgentRunRequest, "root" | "runId" | "taskId" | "sprint" | "phase" | "attempt" | "round" | "config" | "shouldStop" | "timeoutMs"> & { timeoutMs?: number }): Promise<AgentRunResult> {
  const remainingMs = ctx.run.taskStartedAt
    ? Math.max(1000, ctx.config.limits.maxTaskMinutes * 60_000 - activeTaskMs(ctx.run))
    : ctx.config.limits.maxTaskMinutes * 60_000;
  const timeoutMs = request.timeoutMs ?? remainingMs;
  ctx.run.currentStep = { name: `${request.role}:${request.key}`, key: request.key, startedAt: nowIso() };
  persist(ctx);
  const usageBaseline = request.sessionId
    ? ctx.run.usage.sessions?.[request.sessionId] ?? null
    : null;
  const result = await ctx.runner.run({
    root: ctx.root,
    runId: ctx.run.id,
    taskId: ctx.run.taskId ?? "",
    sprint: ctx.run.sprint,
    phase: ctx.run.phase ?? "WORKING",
    attempt: ctx.run.attempt,
    round: ctx.run.reviewRound,
    timeoutMs,
    config: ctx.config,
    shouldStop: shouldStopFile(ctx.store),
    ...request,
    usageBaseline,
  });
  ctx.store.heartbeatLock(ctx.run.id);
  addUsage(ctx, result, request.role);
  return result;
}
