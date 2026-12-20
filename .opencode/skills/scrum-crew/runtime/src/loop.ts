import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type {
  AgentRunRequest,
  AgentRunResult,
  AgentRunner,
} from "./adapters.ts";
import { createRunner } from "./adapters.ts";
import type {
  BoardFile,
  BoardTask,
  BriefMeta,
  LoopConfig,
  MergeIntent,
  ReviewFinding,
  ReviewMeta,
  RunState,
  StateFile,
  TaskPhase,
  Usage,
} from "./types.ts";
import { Store, LockError, ACTIVE_TASK_STATUSES } from "./store.ts";
import {
  artifactPrefix,
  changedTestFiles,
  checkArtifacts,
  checkOwnership,
  checkProtectedPaths,
  checkSize,
  isTaskArtifact,
  runRedProbe,
  sanitizeArtifacts,
  sanitizeLocalPaths,
  validateReviewFile,
  verifyEvidenceText,
} from "./gates.ts";
import { findPublicViolations, isForbiddenPublicPath, SKIP_CONTENT_FILES } from "./public-rules.ts";
import {
  changedNames,
  commitAll,
  commitStaged,
  commitWithTreeInRange,
  stageAll,
  stagedNames,
  currentBranch,
  deleteBranch,
  ensureGitExclude,
  fastForward,
  fetchRemote,
  isAncestor,
  localBranchExists,
  lsRemoteBranch,
  mergeBaseIntoBranch,
  numstat,
  pushBranch,
  rebase,
  remoteExists,
  revParse,
  squashMergeLocal,
  statusPaths,
  treeHash,
  worktreeAdd,
  worktreeRemove,
  listWorktrees,
  git,
} from "./git.ts";
import { GitHubClient } from "./github.ts";
import { assertTransition } from "./machine.ts";
import { configHash } from "./config.ts";
import { rolePrompt } from "./roles.ts";
import { runProcess, sanitizedEnv } from "./process.ts";
import { parseReview } from "./schemas.ts";
import {
  atomicWriteFileSync,
  ensureDir,
  errorMessage,
  exists as pathExists,
  nowIso,
  padSprint,
  readTextIfExists,
  sha256,
  sleep,
  toPosix,
} from "./util.ts";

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

interface LoopContext {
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
}

function shouldStopFile(store: Store): () => boolean {
  return () => existsSync(join(store.scrumDir, "STOP"));
}

function pendingStopRequest(ctx: LoopContext): { reason: string; source: string } | null {
  if (existsSync(join(ctx.store.scrumDir, "STOP"))) {
    return { reason: "STOP file", source: "file" };
  }
  const request = join(ctx.store.runDir(ctx.run.id), "stop.request");
  if (existsSync(request)) {
    return { reason: `soft stop: ${readTextIfExists(request)?.trim() || "soft stop"}`, source: "stop-command" };
  }
  return null;
}

function emptyUsage(): Usage {
  return { tokens: null, costUsd: null };
}

function addNullable(current: number | null, value: number | null | undefined): number | null {
  if (value === null || value === undefined) return current;
  return (current ?? 0) + value;
}

function emptyExtensions() {
  return { attempts: 0, reviewRounds: 0, ciRedCycles: 0, windows: 0 };
}

function ensureRunCompat(run: RunState): void {
  if (typeof run.taskActiveMs !== "number" || !Number.isFinite(run.taskActiveMs)) run.taskActiveMs = 0;
  if (run.taskActiveSince === undefined) run.taskActiveSince = null;
  run.extensions ??= emptyExtensions();
  run.merge ??= null;
  run.briefHash ??= null;
}

function briefIntegrityIssue(ctx: LoopContext): string | null {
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

function freezeActiveTime(run: RunState, now = Date.now()): void {
  ensureRunCompat(run);
  if (!run.taskActiveSince) return;
  const started = Date.parse(run.taskActiveSince);
  if (Number.isFinite(started)) {
    run.taskActiveMs = (run.taskActiveMs ?? 0) + Math.max(0, now - started);
  }
  run.taskActiveSince = null;
}

function activeTaskMs(run: RunState, now = Date.now()): number {
  ensureRunCompat(run);
  const since = run.taskActiveSince ? Date.parse(run.taskActiveSince) : Number.NaN;
  return (run.taskActiveMs ?? 0) + (Number.isFinite(since) ? Math.max(0, now - since) : 0);
}

function effectiveLimit(ctx: LoopContext, key: "attempts" | "reviewRounds" | "ciRedCycles"): number {
  ensureRunCompat(ctx.run);
  const base = key === "attempts"
    ? ctx.config.limits.maxAttempts
    : key === "reviewRounds"
      ? ctx.config.limits.maxReviewRounds
      : ctx.config.limits.maxCiRedCycles;
  return base + (ctx.run.extensions?.[key] ?? 0);
}

function newRunState(id: string, sprint: number, config: LoopConfig, maxTasks: number | null): RunState {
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

async function checkStagedPublicRules(worktree: string): Promise<string[]> {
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

function makeRunId(): string {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const random = Math.random().toString(16).slice(2, 8).padEnd(6, "0");
  return `run-${stamp}-${random}`;
}

function persist(ctx: LoopContext): void {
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

function event(ctx: LoopContext, type: string, data: Record<string, unknown> = {}, taskId?: string | null): void {
  ctx.store.appendEvent({
    run: ctx.run.id,
    task: taskId === undefined ? ctx.run.taskId : taskId,
    type,
    data,
  });
}

function updateTask(ctx: LoopContext, taskId: string, patch: Partial<BoardTask>): void {
  ctx.store.updateBoardTask(ctx.board, taskId, patch);
}

function setPhase(ctx: LoopContext, phase: TaskPhase | null): void {
  if (ctx.run.phase && phase) {
    assertTransition(ctx.run.phase, phase);
  }
  ctx.run.phase = phase;
  ctx.run.currentStep = null;
}

function addUsage(ctx: LoopContext, result: AgentRunResult, role: string): void {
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
  ctx.run.usage.tokens = addNullable(ctx.run.usage.tokens, result.usage.tokens);
  ctx.run.usage.costUsd = addNullable(ctx.run.usage.costUsd, result.usage.costUsd);
  ctx.run.usage.taskTokens = addNullable(ctx.run.usage.taskTokens, result.usage.tokens);
  ctx.run.usage.taskCostUsd = addNullable(ctx.run.usage.taskCostUsd, result.usage.costUsd);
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

function budgetThresholdExceeded(ctx: LoopContext): string | null {
  const limits = ctx.config.limits;
  const ratio = limits.pauseAtBudgetRatio;
  const checks: [string, number | null, number | null][] = [
    ["run tokens", ctx.run.usage.tokens, limits.maxRunTokens],
    ["run cost", ctx.run.usage.costUsd, limits.maxRunCostUsd],
    ["task tokens", ctx.run.usage.taskTokens, limits.maxTaskTokens],
    ["task cost", ctx.run.usage.taskCostUsd, limits.maxTaskCostUsd],
  ];
  for (const [name, used, limit] of checks) {
    if (used !== null && limit !== null && limit > 0 && used >= limit * ratio) {
      return `${name} reached ${used} of ${limit} (threshold ${Math.round(ratio * 100)}%)`;
    }
  }
  return null;
}

async function stopRun(ctx: LoopContext, reason: string, source: string): Promise<number> {
  freezeActiveTime(ctx.run);
  ctx.run.status = "stopped";
  ctx.run.stopReason = reason;
  ctx.run.pause = { reason: "stopped", taskId: ctx.run.taskId ?? undefined };
  event(ctx, "stop_requested", { source, reason });
  event(ctx, "run_stopped", { reason });
  persist(ctx);
  return EXIT.STOPPED;
}

async function pauseRun(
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

async function finishRun(ctx: LoopContext): Promise<number> {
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

async function escalateRun(ctx: LoopContext, message: string): Promise<number> {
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

async function cleanupWorktree(ctx: LoopContext, force = false): Promise<void> {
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

function resetTaskState(ctx: LoopContext): void {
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

async function handleLimit(ctx: LoopContext, reason: string): Promise<number | null> {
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

function approvalForTask(store: Store, taskId: string): Set<string> {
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

function existingReviewRound(store: Store, sprint: number, taskId: string): number {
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

async function selectTask(ctx: LoopContext): Promise<number | null> {
  const active = ctx.board.tasks.filter(
    (task) => task.sprint === ctx.run.sprint && ACTIVE_TASK_STATUSES.has(task.status),
  );
  if (active.length > 0) {
    return pauseRun(ctx, "active_tasks_exist", {
      tasks: active.map((task) => task.id),
    });
  }
  const candidates = ctx.board.tasks.filter(
    (task) => task.sprint === ctx.run.sprint && task.status === "ready",
  );
  const requested = ctx.requestedTask;
  const filtered = requested ? candidates.filter((task) => task.id === requested) : candidates;
  if (requested && filtered.length === 0) {
    throw new Error(`task ${requested} is not ready in board.json for sprint ${ctx.run.sprint}`);
  }
  for (const task of filtered) {
    const meta = ctx.store.loadBrief(task, ctx.run.sprint, { requireRole: true });
    const missingDeps = (task.depends_on ?? []).filter((dep) => {
      const depTask = ctx.board.tasks.find((entry) => entry.id === dep);
      return !depTask || depTask.status !== "done";
    });
    if (missingDeps.length > 0) {
      if (requested) throw new Error(`task ${task.id} depends on unfinished tasks: ${missingDeps.join(", ")}`);
      continue;
    }
    if (meta.human_gates.length > 0) {
      const approved = approvalForTask(ctx.store, task.id);
      const missing = meta.human_gates.filter((gate) => !approved.has(gate));
      if (missing.length > 0) {
        event(ctx, "human_gate_requested", { gates: missing, task: task.id }, task.id);
        ctx.run.pause = { reason: "human_gate", taskId: task.id, gates: missing };
        ctx.run.status = "paused";
        event(ctx, "paused", { reason: "human_gate", gates: missing, task: task.id }, task.id);
        persist(ctx);
        return EXIT.PAUSED;
      }
    }
    ctx.run.taskId = task.id;
    ctx.task = task;
    ctx.brief = meta;
    ctx.run.phase = "PREPARING";
    ctx.run.attempt = 0;
    ctx.run.reviewRound = existingReviewRound(ctx.store, ctx.run.sprint, task.id);
    ctx.run.ciRedCycles = 0;
    ctx.run.workerSession = null;
    ctx.run.reviewerSession = null;
    ctx.run.securitySession = null;
    ctx.run.pr = null;
    ctx.run.branch = null;
    ctx.run.worktree = null;
    ctx.run.baseSha = null;
    ctx.run.taskStartedAt = nowIso();
    ctx.run.taskActiveMs = 0;
    ctx.run.taskActiveSince = nowIso();
    ctx.run.extensions = emptyExtensions();
    ctx.run.usage.taskTokens = null;
    ctx.run.usage.taskCostUsd = null;
    ctx.run.lastError = null;
    ctx.run.pendingAnswer = null;
    ctx.run.resumeAfterQuestion = false;
    updateTask(ctx, task.id, {
      status: "claimed",
      owner: meta.role ?? ctx.config.agent.opencode.workerAgent,
      reason: null,
      pr: null,
      branch: null,
      question: null,
    });
    event(
      ctx,
      "task_picked",
      {
        tier: meta.tier,
        owns: meta.owns,
        change: meta.change,
        role: meta.role ?? null,
        skills: meta.skills ?? [],
        agent: ctx.config.agent.opencode.workerAgent,
      },
      task.id,
    );
    persist(ctx);
    return null;
  }
  return finishRun(ctx);
}

async function runAgent(ctx: LoopContext, request: Omit<AgentRunRequest, "root" | "runId" | "taskId" | "sprint" | "phase" | "attempt" | "round" | "config" | "shouldStop" | "timeoutMs"> & { timeoutMs?: number }): Promise<AgentRunResult> {
  const remainingMs = ctx.run.taskStartedAt
    ? Math.max(1000, ctx.config.limits.maxTaskMinutes * 60_000 - activeTaskMs(ctx.run))
    : ctx.config.limits.maxTaskMinutes * 60_000;
  const timeoutMs = request.timeoutMs ?? remainingMs;
  ctx.run.currentStep = { name: `${request.role}:${request.key}`, key: request.key, startedAt: nowIso() };
  persist(ctx);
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
  });
  ctx.store.heartbeatLock(ctx.run.id);
  addUsage(ctx, result, request.role);
  return result;
}

function promptHeader(ctx: LoopContext): string {
  const taskId = ctx.run.taskId ?? "";
  const taskDir = `.scrum/sprints/${padSprint(ctx.run.sprint)}/tasks/${taskId}`;
  const roleHeading = ctx.brief?.role ? rolePrompt(ctx.brief.role, ctx.brief.skills ?? []) : "";
  return [
    `Ты работаешь в git worktree: ${ctx.run.worktree}`,
    `Задача: ${taskId}. Tier: ${ctx.brief?.tier}. Change: ${ctx.brief?.change}.`,
    ...(roleHeading ? ["", roleHeading] : []),
    `Прочитай AGENTS.md, .scrum/README.md и ${taskDir}/brief.md.`,
    `Разрешённые пути (owns): ${(ctx.brief?.owns ?? []).join(", ")}.`,
    `Артефакты пиши в ${taskDir}/: report.md, handoff.md, evidence/.`,
    "Тестовые данные: только вымышленные; телефон собирай из частей/helper, не пиши полный 11-значный номер даже в комментариях/примерах/регулярках (check:public); email только example.com/example.org.",
    "Не пиши state/board/events/budget/README/reviews/questions, не делай push/merge/PR, не меняй чужие файлы.",
  ].join("\n");
}

function workerPrompt(ctx: LoopContext, mode: "WORKING" | "FIXING"): string {
  const parts = [promptHeader(ctx)];
  parts.push("");
  parts.push("Выполни задачу по brief: RED → GREEN → REFACTOR, тесты и evidence. В конце оставь report.md, handoff.md и непустой evidence/.");
  if (ctx.run.lastError) {
    parts.push("");
    parts.push(`Предыдущая ошибка/причина исправления: ${ctx.run.lastError}`);
  }
  if (ctx.run.phase === "FIXING") {
    const reviewFiles = [
      ctx.store.reviewPath(ctx.run.sprint, ctx.run.taskId ?? "", ctx.run.reviewRound, false),
      ctx.store.reviewPath(ctx.run.sprint, ctx.run.taskId ?? "", ctx.run.reviewRound, true),
    ];
    for (const file of reviewFiles) {
      if (!existsSync(file)) continue;
      try {
        const { meta } = parseReview(readFileSync(file, "utf8"));
        if (meta.verdict === "REQUEST_CHANGES") {
          parts.push("");
          parts.push(`Блокирующие находки ревью (${toPosix(file)}):`);
          for (const finding of meta.blocking) {
            parts.push(`- ${finding.severity} ${finding.file}: ${finding.finding}`);
          }
        }
      } catch {
        // invalid review artifacts are handled before FIXING
      }
    }
    if (ctx.run.worktree) {
      const evidencePath = join(
        ctx.store.worktreeTaskDir(ctx.run.worktree, ctx.run.sprint, ctx.run.taskId ?? ""),
        "evidence",
        `verify-${ctx.run.attempt}.txt`,
      );
      const evidence = readTextIfExists(evidencePath);
      if (evidence) {
        parts.push("");
        parts.push("Последний verify:");
        parts.push(evidence.slice(-5000));
      }
    }
  }
  if (ctx.run.resumeAfterQuestion && ctx.run.pendingAnswer) {
    parts.push("");
    parts.push(`Ответ владельца на вопрос ${ctx.run.pendingAnswer.id}:`);
    parts.push(ctx.run.pendingAnswer.answer ?? "");
  }
  parts.push("");
  parts.push("Пиши файлы только в этом worktree. Не создавай вопрос через чат: если нужен человек, создай файл question.md в папке задачи.");
  return parts.join("\n");
}

function reviewPrompt(ctx: LoopContext, security: boolean): string {
  const taskId = ctx.run.taskId ?? "";
  const taskDir = `.scrum/sprints/${padSprint(ctx.run.sprint)}/tasks/${taskId}`;
  const agent = security
    ? ctx.config.agent.opencode.securityReviewerAgent
    : ctx.config.agent.opencode.reviewerAgent;
  const rel = security
    ? `.scrum/reviews/${padSprint(ctx.run.sprint)}-${taskId}-security-r${ctx.run.reviewRound}.md`
    : `.scrum/reviews/${padSprint(ctx.run.sprint)}-${taskId}-r${ctx.run.reviewRound}.md`;
  return [
    `Ты — ${agent}, независимый ${security ? "security/a11y-ревьюер" : "ревьюер"} задачи ${taskId}.`,
    `Рабочая папка (worktree): ${ctx.run.worktree}.`,
    "Прочитай brief.md, report.md, handoff.md, evidence/, diff относительно базового коммита и приложенный change.",
    "Не правь код и не запускай merge/push. Единственная запись — review-файл.",
    `Создай файл ${rel} со строгим YAML frontmatter и телом ревью.`,
    "Frontmatter:",
    "---",
    `task: ${JSON.stringify(taskId)}`,
    "verdict: APPROVE  # или REQUEST_CHANGES",
    "pr: null",
    `round: ${ctx.run.reviewRound}`,
    `reviewer: ${JSON.stringify(agent)}`,
    "blocking: []  # при REQUEST_CHANGES: 1–3 записи вида '- severity: P1 / file: path:line / finding: text'",
    "---",
    "Правила: APPROVE requires empty blocking. REQUEST_CHANGES requires 1–3 blocking findings severity P0–P2. P3 не блокирует.",
    `Tier задачи: ${ctx.brief?.tier}. Проверь AC, RED-evidence, drift, отсутствие ослабления тестов и секретов.`,
    `Пути: ${taskDir}/brief.md, ${taskDir}/report.md, ${taskDir}/evidence/.`,
  ].join("\n");
}

function findVerifyTail(ctx: LoopContext): string {
  if (!ctx.run.worktree || !ctx.run.taskId) return "";
  const path = join(
    ctx.store.worktreeTaskDir(ctx.run.worktree, ctx.run.sprint, ctx.run.taskId),
    "evidence",
    `verify-${ctx.run.attempt}.txt`,
  );
  return readTextIfExists(path) ?? "";
}

async function checkTaskQuestion(ctx: LoopContext): Promise<boolean> {
  if (!ctx.run.worktree || !ctx.run.taskId) return false;
  const taskDir = ctx.store.worktreeTaskDir(ctx.run.worktree, ctx.run.sprint, ctx.run.taskId);
  const questionFile = join(taskDir, "question.md");
  if (!existsSync(questionFile)) return false;
  const content = sanitizeLocalPaths(readFileSync(questionFile, "utf8").trim(), [
    ctx.run.worktree,
    ctx.root,
    tmpdir(),
  ]);
  if (content === "") return false;
  const questionsDir = join(ctx.store.scrumDir, "questions");
  const existing = existsSync(questionsDir)
    ? readdirSync(questionsDir).filter((name) => /^\d+\.md$/.test(name))
    : [];
  const max = existing.reduce((acc, name) => Math.max(acc, Number.parseInt(name, 10)), 0);
  const id = String(max + 1).padStart(2, "0");
  const body = [
    "# Вопрос " + id,
    "",
    `> Run: ${ctx.run.id} · Task: ${ctx.run.taskId} · Sprint: ${padSprint(ctx.run.sprint)} · Tier: ${ctx.brief?.tier}`,
    "",
    content,
    "",
    "## Ответ",
    "",
    "<!-- crew-loop:answer -->",
    "",
  ].join("\n");
  atomicWriteFileSync(ctx.store.questionPath(id), body);
  rmSync(questionFile, { force: true });
  updateTask(ctx, ctx.run.taskId, { question: `.scrum/questions/${id}.md` });
  ctx.store.checkpointTask(ctx.run.id, ctx.run.taskId, taskDir);
  event(ctx, "question_asked", { questionId: id, artifact: `.scrum/questions/${id}.md` });
  freezeActiveTime(ctx.run);
  ctx.run.status = "paused";
  ctx.run.pause = { reason: "question", questionId: id, taskId: ctx.run.taskId };
  ctx.run.currentStep = null;
  event(ctx, "paused", { reason: "question", questionId: id });
  persist(ctx);
  return true;
}

async function handleWorkerPhase(ctx: LoopContext, phase: "WORKING" | "FIXING"): Promise<number | null> {
  if (!ctx.run.taskId || !ctx.brief || !ctx.run.worktree) throw new Error("worker phase without prepared task");
  const isResumeAfterQuestion = ctx.run.resumeAfterQuestion;
  const replaying = Boolean(ctx.replayingStep && ctx.run.currentStep?.name.startsWith("worker:"));
  if (!isResumeAfterQuestion && !replaying) {
    if (ctx.run.attempt >= effectiveLimit(ctx, "attempts")) {
      return handleLimit(ctx, "attempts");
    }
    ctx.run.attempt += 1;
  }
  const key = `worker:${ctx.run.attempt}${isResumeAfterQuestion ? "-answer" : ""}`;
  ctx.replayingStep = false;
  const agent = ctx.config.agent.opencode.workerAgent;
  updateTask(ctx, ctx.run.taskId, { status: "in_progress" });
  event(ctx, "attempt_started", { attempt: ctx.run.attempt, phase, key });
  const result = await runAgent(ctx, {
    cwd: ctx.run.worktree,
    role: "worker",
    key,
    agent,
    model: ctx.config.agent.opencode.workerModel,
    sessionId: ctx.run.workerSession,
    prompt: workerPrompt(ctx, phase),
    logDir: ctx.store.runLogDir(ctx.run.id, ctx.run.taskId),
  });
  if (result.sessionId) ctx.run.workerSession = result.sessionId;
  if (result.stopped) {
    event(ctx, "worker_finished", { exit: null, stopped: true, timedOut: false });
    return stopRun(ctx, "STOP file", "file");
  }
  event(ctx, "worker_finished", {
    exit: result.exitCode,
    timedOut: result.timedOut,
    error: result.error,
    session: result.sessionId,
  });
  const taskDir = ctx.store.worktreeTaskDir(ctx.run.worktree, ctx.run.sprint, ctx.run.taskId);
  if (!result.error && !result.timedOut && result.exitCode === 0) {
    ctx.store.checkpointTask(ctx.run.id, ctx.run.taskId, taskDir);
    if (await checkTaskQuestion(ctx)) return EXIT.PAUSED;
    if (isResumeAfterQuestion) {
      ctx.run.resumeAfterQuestion = false;
      ctx.run.pendingAnswer = null;
    }
    ctx.run.lastError = null;
    setPhase(ctx, "VERIFYING");
    persist(ctx);
    return null;
  }
  ctx.store.checkpointTask(ctx.run.id, ctx.run.taskId, taskDir);
  const reason = result.timedOut
    ? "worker timed out"
    : result.error ?? `worker exited with ${String(result.exitCode)}`;
  ctx.run.lastError = reason;
  persist(ctx);
  if (ctx.run.attempt >= effectiveLimit(ctx, "attempts")) return handleLimit(ctx, "attempts");
  setPhase(ctx, "FIXING");
  persist(ctx);
  return null;
}

async function verifyOnce(
  ctx: LoopContext,
  command: string,
  evidenceName: string,
  attempt: number,
): Promise<{ ok: boolean; reasons: string[]; stopped: boolean }> {
  if (!ctx.run.worktree || !ctx.run.taskId) throw new Error("verify without worktree");
  const taskDir = ctx.store.worktreeTaskDir(ctx.run.worktree, ctx.run.sprint, ctx.run.taskId);
  const evidenceDir = join(taskDir, "evidence");
  const cwd = ctx.run.worktree;
  const head = await revParse(cwd, "HEAD");
  const result = await runProcess({
    command,
    shell: true,
    cwd,
    env: sanitizedEnv(),
    timeoutMs: ctx.config.limits.commandTimeoutMinutes * 60_000,
    shouldStop: shouldStopFile(ctx.store),
  });
  const reasons: string[] = [];
  if (result.error) reasons.push(`verify could not start: ${result.error}`);
  if (result.timedOut) reasons.push("verify timed out");
  if (result.stopped) reasons.push("verify stopped");
  if (!result.error && !result.timedOut && !result.stopped && result.exitCode !== 0) {
    reasons.push(`verify exited with ${String(result.exitCode)}`);
  }
  if (result.exitCode === 0 && !result.error && !result.timedOut && !result.stopped) {
    reasons.length = 0;
  }
  const combined = sanitizeLocalPaths(
    `${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}`,
    [cwd, ctx.root, tmpdir()],
  );
  const evidence = sanitizeLocalPaths(
    verifyEvidenceText({
      command,
      cwd,
      head,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      stopped: result.stopped,
      output: combined,
    }),
    [cwd, ctx.root, tmpdir()],
  );
  atomicWriteFileSync(join(evidenceDir, evidenceName), evidence);
  atomicWriteFileSync(join(ctx.store.runLogDir(ctx.run.id, ctx.run.taskId), evidenceName), evidence);
  ctx.store.checkpointTask(ctx.run.id, ctx.run.taskId, taskDir);
  return { ok: reasons.length === 0, reasons, stopped: result.stopped };
}

async function handleVerifying(ctx: LoopContext): Promise<number | null> {
  if (!ctx.run.taskId || !ctx.brief || !ctx.run.worktree || !ctx.run.baseSha) {
    throw new Error("VERIFYING without prepared task");
  }
  const worktree = ctx.run.worktree;
  const taskId = ctx.run.taskId;
  const taskDir = ctx.store.worktreeTaskDir(worktree, ctx.run.sprint, taskId);
  const evidenceDir = join(taskDir, "evidence");
  ctx.run.currentStep = { name: "verify", key: `verify:${ctx.run.attempt}`, startedAt: nowIso() };
  persist(ctx);

  const briefIssue = briefIntegrityIssue(ctx);
  if (briefIssue) throw new Error(briefIssue);

  sanitizeArtifacts(taskDir, [worktree, ctx.root, tmpdir()]);
  await stageAll(worktree);
  const publicViolations = await checkStagedPublicRules(worktree);
  if (publicViolations.length > 0) {
    const publicReasons = publicViolations.map((violation) => `public check failed: ${violation}`);
    event(ctx, "verify_failed", { attempt: ctx.run.attempt, reasons: publicReasons });
    const skipped = sanitizeLocalPaths(
      verifyEvidenceText({
        command: "public-check",
        cwd: worktree,
        head: await revParse(worktree, "HEAD"),
        exitCode: 1,
        timedOut: false,
        stopped: false,
        output: `verify skipped because public check failed:\n${publicViolations.join("\n")}`,
      }),
      [worktree, ctx.root, tmpdir()],
    );
    atomicWriteFileSync(join(evidenceDir, `verify-${ctx.run.attempt}.txt`), skipped);
    ctx.store.checkpointTask(ctx.run.id, taskId, taskDir);
    ctx.run.currentStep = null;
    ctx.run.lastError = publicReasons.join("; ");
    updateTask(ctx, taskId, { status: "changes_requested", reason: ctx.run.lastError });
    if (ctx.run.attempt >= effectiveLimit(ctx, "attempts")) return handleLimit(ctx, "attempts");
    setPhase(ctx, "FIXING");
    persist(ctx);
    return null;
  }
  await commitStaged(worktree, `task ${taskId}: attempt ${ctx.run.attempt}`);
  const changed = await changedNames(worktree, ctx.run.baseSha);
  const reasons: string[] = [];
  const diffNonArtifact = changed.filter((path) => !path.startsWith(artifactPrefix(ctx.run.sprint, taskId)));
  if (diffNonArtifact.length === 0) reasons.push("diff has no changes outside task artifacts");
  const protectedViolations = checkProtectedPaths(changed, ctx.config);
  if (protectedViolations.length > 0) reasons.push(`protected paths changed: ${protectedViolations.join(", ")}`);
  const ownershipViolations = checkOwnership(changed, ctx.brief, ctx.run.sprint);
  if (ownershipViolations.length > 0) reasons.push(`paths outside owns: ${ownershipViolations.join(", ")}`);
  const artifacts = checkArtifacts(taskDir, ctx.brief.tier);
  reasons.push(...artifacts.reasons);
  const stats = await numstat(worktree, ctx.run.baseSha);
  const size = checkSize(stats, ctx.config);
  reasons.push(...size.reasons);
  const tests = changedTestFiles(changed, ctx.config);
  const needsRed = ctx.config.gates.redEvidenceTiers.includes(ctx.brief.tier);
  if (needsRed) {
    if (tests.length === 0) reasons.push("T1/T2 requires test changes in diff");
    if (!ctx.config.commands.redProbe) reasons.push("commands.redProbe is not configured for T1/T2");
  }
  let verifyOk = false;
  let stopped = false;
  if (reasons.length === 0) {
    if (needsRed) {
      const redPath = join(evidenceDir, `red-${ctx.run.attempt}.txt`);
      const tempDir = resolve(ctx.root, ctx.config.git.worktreeDir, `red-${taskId}-${ctx.run.attempt}-${Math.random().toString(16).slice(2, 6)}`);
      const red = await runRedProbe({
        root: ctx.root,
        repoRoot: ctx.root,
        taskWorktree: worktree,
        baseSha: ctx.run.baseSha,
        testFiles: tests,
        command: ctx.config.commands.redProbe ?? "",
        tempDir,
        timeoutMs: ctx.config.limits.commandTimeoutMinutes * 60_000,
        expectedPattern: ctx.config.gates.redProbeExpectedPattern,
        evidencePath: redPath,
        env: sanitizedEnv(),
        shouldStop: shouldStopFile(ctx.store),
      });
      ctx.store.checkpointTask(ctx.run.id, taskId, taskDir);
      if (red.stopped) {
        event(ctx, "red_probe_failed", { stopped: true });
        return stopRun(ctx, "STOP file", "file");
      }
      if (red.ok) {
        event(ctx, "red_probe_passed", { attempt: ctx.run.attempt, files: tests });
      } else {
        event(ctx, "red_probe_failed", { attempt: ctx.run.attempt, reasons: red.reasons });
        reasons.push(`RED probe failed: ${red.reasons.join("; ")}`);
      }
    }
    if (reasons.length === 0) {
      const command = ctx.brief.tier === "T0"
        ? ctx.config.commands.verifyT0 ?? ctx.config.commands.verify ?? ""
        : ctx.config.commands.verify ?? "";
      const verify = await verifyOnce(ctx, command, `verify-${ctx.run.attempt}.txt`, ctx.run.attempt);
      if (verify.stopped) {
        event(ctx, "verify_failed", { attempt: ctx.run.attempt, stopped: true });
        return stopRun(ctx, "STOP file", "file");
      }
      verifyOk = verify.ok;
      stopped = verify.stopped;
      reasons.push(...verify.reasons);
      if (verify.ok) event(ctx, "verify_passed", { attempt: ctx.run.attempt, command });
      else event(ctx, "verify_failed", { attempt: ctx.run.attempt, command, reasons: verify.reasons });
    } else {
      const skipped = sanitizeLocalPaths(
        verifyEvidenceText({
          command: "verify",
          cwd: worktree,
          head: await revParse(worktree, "HEAD"),
          exitCode: 1,
          timedOut: false,
          stopped: false,
          output: `verify skipped because static gates failed:\n${reasons.join("\n")}`,
        }),
        [worktree, ctx.root, tmpdir()],
      );
      atomicWriteFileSync(join(evidenceDir, `verify-${ctx.run.attempt}.txt`), skipped);
    }
  } else {
    const skipped = sanitizeLocalPaths(
      verifyEvidenceText({
        command: "verify",
        cwd: worktree,
        head: await revParse(worktree, "HEAD"),
        exitCode: 1,
        timedOut: false,
        stopped: false,
        output: `verify skipped because static gates failed:\n${reasons.join("\n")}`,
      }),
      [worktree, ctx.root, tmpdir()],
    );
    atomicWriteFileSync(join(evidenceDir, `verify-${ctx.run.attempt}.txt`), skipped);
    event(ctx, "verify_failed", { attempt: ctx.run.attempt, reasons });
  }
  sanitizeArtifacts(taskDir, [worktree, ctx.root, tmpdir()]);
  await stageAll(worktree);
  const latePublicViolations = await checkStagedPublicRules(worktree);
  if (latePublicViolations.length > 0) {
    reasons.push(...latePublicViolations.map((violation) => `public check failed: ${violation}`));
    ctx.run.lastError = reasons.join("; ");
    ctx.store.checkpointTask(ctx.run.id, taskId, taskDir);
    ctx.run.currentStep = null;
    updateTask(ctx, taskId, { status: "changes_requested", reason: ctx.run.lastError });
    if (ctx.run.attempt >= effectiveLimit(ctx, "attempts")) return handleLimit(ctx, "attempts");
    setPhase(ctx, "FIXING");
    persist(ctx);
    return null;
  }
  await commitStaged(worktree, `task ${taskId}: evidence ${ctx.run.attempt}`);
  ctx.store.checkpointTask(ctx.run.id, taskId, taskDir);
  ctx.run.currentStep = null;
  if (reasons.length === 0 && verifyOk && !stopped) {
    if (ctx.run.reviewRound >= effectiveLimit(ctx, "reviewRounds")) {
      return handleLimit(ctx, "review_rounds");
    }
    ctx.run.reviewRound += 1;
    ctx.run.lastError = null;
    updateTask(ctx, taskId, { status: "in_review" });
    setPhase(ctx, "REVIEWING");
    persist(ctx);
    return null;
  }
  ctx.run.lastError = reasons.join("; ");
  updateTask(ctx, taskId, { status: "changes_requested", reason: ctx.run.lastError });
  if (ctx.run.attempt >= effectiveLimit(ctx, "attempts")) return handleLimit(ctx, "attempts");
  setPhase(ctx, "FIXING");
  persist(ctx);
  return null;
}

function reviewFindings(ctx: LoopContext, security: boolean): ReviewFinding[] {
  const path = ctx.store.reviewPath(ctx.run.sprint, ctx.run.taskId ?? "", ctx.run.reviewRound, security);
  if (!existsSync(path)) return [];
  try {
    return parseReview(readFileSync(path, "utf8")).meta.blocking;
  } catch {
    return [];
  }
}

async function handleReviewing(ctx: LoopContext): Promise<number | null> {
  if (!ctx.run.taskId || !ctx.brief || !ctx.run.worktree || ctx.run.reviewRound < 1) {
    throw new Error("REVIEWING without task or round");
  }
  const taskId = ctx.run.taskId;
  const round = ctx.run.reviewRound;
  const worktree = ctx.run.worktree;
  const primary = await runReviewSession(ctx, false);
  if (primary !== null) return primary;
  const primaryMeta = ctx.lastReviewMeta as ReviewMeta | undefined;
  if (!primaryMeta) throw new Error("reviewer did not produce a validated artifact");
  event(ctx, "review_verdict", {
    verdict: primaryMeta.verdict,
    round,
    reviewer: primaryMeta.reviewer,
    blocking: primaryMeta.blocking.length,
    artifact: `.scrum/reviews/${padSprint(ctx.run.sprint)}-${taskId}-r${round}.md`,
  });
  if (primaryMeta.verdict === "REQUEST_CHANGES") {
    ctx.run.lastError = `review round ${round}: ${primaryMeta.blocking.map((item) => `${item.severity} ${item.file}: ${item.finding}`).join("; ")}`;
    updateTask(ctx, taskId, { status: "changes_requested", reason: ctx.run.lastError });
    if (round >= effectiveLimit(ctx, "reviewRounds")) return handleLimit(ctx, "review_rounds");
    setPhase(ctx, "FIXING");
    persist(ctx);
    return null;
  }
  const needsSecurity = ctx.config.gates.securityReviewTiers.includes(ctx.brief.tier);
  if (needsSecurity) {
    const securityResult = await runReviewSession(ctx, true);
    if (securityResult !== null) return securityResult;
    const securityMeta = ctx.lastReviewMeta as ReviewMeta | undefined;
    if (!securityMeta) throw new Error("security reviewer did not produce a validated artifact");
    event(ctx, "review_verdict", {
      verdict: securityMeta.verdict,
      round,
      reviewer: securityMeta.reviewer,
      security: true,
      blocking: securityMeta.blocking.length,
      artifact: `.scrum/reviews/${padSprint(ctx.run.sprint)}-${taskId}-security-r${round}.md`,
    });
    if (securityMeta.verdict === "REQUEST_CHANGES") {
      ctx.run.lastError = `security review round ${round}: ${securityMeta.blocking.map((item) => `${item.severity} ${item.file}: ${item.finding}`).join("; ")}`;
      updateTask(ctx, taskId, { status: "changes_requested", reason: ctx.run.lastError });
      if (round >= effectiveLimit(ctx, "reviewRounds")) return handleLimit(ctx, "review_rounds");
      setPhase(ctx, "FIXING");
      persist(ctx);
      return null;
    }
  }
  updateTask(ctx, taskId, { status: "approved", reason: null });
  setPhase(ctx, "MERGING");
  ctx.run.lastError = null;
  persist(ctx);
  return null;
}

async function runReviewSession(ctx: LoopContext, security: boolean): Promise<number | null> {
  if (!ctx.run.taskId || !ctx.run.worktree || ctx.run.reviewRound < 1) throw new Error("review without task");
  const taskId = ctx.run.taskId;
  const round = ctx.run.reviewRound;
  const worktree = ctx.run.worktree;
  const agent = security
    ? ctx.config.agent.opencode.securityReviewerAgent
    : ctx.config.agent.opencode.reviewerAgent;
  const key = `${security ? "security" : "reviewer"}:${round}`;
  event(ctx, "review_started", { round, security, reviewer: agent });
  const result = await runAgent(ctx, {
    cwd: worktree,
    role: security ? "security" : "reviewer",
    key,
    agent,
    model: security ? ctx.config.agent.opencode.securityReviewerModel : ctx.config.agent.opencode.reviewerModel,
    sessionId: null,
    prompt: reviewPrompt(ctx, security),
    logDir: ctx.store.runLogDir(ctx.run.id, taskId),
  });
  if (result.sessionId) {
    if (security) ctx.run.securitySession = result.sessionId;
    else ctx.run.reviewerSession = result.sessionId;
  }
  if (result.stopped) {
    return stopRun(ctx, "STOP file", "file");
  }
  if (result.error || result.timedOut || result.exitCode !== 0) {
    throw new Error(`reviewer failed: ${result.error ?? `exit ${String(result.exitCode)}`}`);
  }
  const rel = security
    ? `.scrum/reviews/${padSprint(ctx.run.sprint)}-${taskId}-security-r${round}.md`
    : `.scrum/reviews/${padSprint(ctx.run.sprint)}-${taskId}-r${round}.md`;
  const worktreeReview = join(worktree, rel);
  if (!existsSync(worktreeReview)) throw new Error(`review artifact missing: ${rel}`);
  const source = sanitizeLocalPaths(readFileSync(worktreeReview, "utf8"), [
    worktree,
    ctx.root,
    tmpdir(),
  ]);
  const meta = validateReviewFile(source, {
    task: taskId,
    round,
    reviewer: agent,
    pr: ctx.run.pr,
  });
  const mainReview = security
    ? ctx.store.reviewPath(ctx.run.sprint, taskId, round, true)
    : ctx.store.reviewPath(ctx.run.sprint, taskId, round, false);
  let finalMeta = meta;
  if (existsSync(mainReview)) {
    // Never overwrite review history: replay validates and keeps the existing verdict.
    const existingSource = sanitizeLocalPaths(readFileSync(mainReview, "utf8"), [worktree, ctx.root, tmpdir()]);
    finalMeta = validateReviewFile(existingSource, {
      task: taskId,
      round,
      reviewer: agent,
      pr: ctx.run.pr,
    });
  } else {
    atomicWriteFileSync(mainReview, source);
  }
  rmSync(worktreeReview, { force: true });
  ctx.store.checkpointTask(ctx.run.id, taskId, ctx.store.worktreeTaskDir(worktree, ctx.run.sprint, taskId));
  ctx.lastReviewMeta = finalMeta;
  return null;
}

async function approveChecked(ctx: LoopContext): Promise<void> {
  if (!ctx.run.taskId || !ctx.brief || ctx.run.reviewRound < 1) {
    throw new Error("merge without approved review");
  }
  const round = ctx.run.reviewRound;
  const check = (security: boolean): void => {
    const path = ctx.store.reviewPath(ctx.run.sprint, ctx.run.taskId ?? "", round, security);
    if (!existsSync(path)) throw new Error(`review artifact missing: ${toPosix(path)}`);
    const meta = validateReviewFile(readFileSync(path, "utf8"), {
      task: ctx.run.taskId ?? "",
      round,
      reviewer: security
        ? ctx.config.agent.opencode.securityReviewerAgent
        : ctx.config.agent.opencode.reviewerAgent,
      pr: ctx.run.pr,
    });
    if (meta.verdict !== "APPROVE") throw new Error(`review ${toPosix(path)} is not APPROVE`);
  };
  check(false);
  if (ctx.config.gates.securityReviewTiers.includes(ctx.brief.tier)) check(true);
}

function prBody(ctx: LoopContext): string {
  const taskId = ctx.run.taskId ?? "";
  const taskDir = `.scrum/sprints/${padSprint(ctx.run.sprint)}/tasks/${taskId}`;
  const reviewDir = `.scrum/reviews/${padSprint(ctx.run.sprint)}-${taskId}-r${ctx.run.reviewRound}.md`;
  return [
    `Task: ${taskId}`,
    `Tier: ${ctx.brief?.tier}`,
    `Change: ${ctx.brief?.change}`,
    `Sprint: ${padSprint(ctx.run.sprint)}`,
    `Brief: ${taskDir}/brief.md`,
    `Report: ${taskDir}/report.md`,
    `Evidence: ${taskDir}/evidence/`,
    `Review: ${reviewDir}`,
    `Run: ${ctx.run.id}`,
    "",
    "## Checks",
    "",
    "- verify: passed in worktree before push",
    "- review: APPROVE artifact present",
    "",
  ].join("\n");
}

async function localMergeCommit(ctx: LoopContext, intent: MergeIntent): Promise<string | null> {
  const tip = await revParse(ctx.root, ctx.config.git.baseBranch);
  if (!tip || tip === intent.baseBefore) return null;
  const headTree = await treeHash(ctx.root, intent.head);
  if (!headTree) return null;
  if ((await treeHash(ctx.root, tip)) === headTree) return tip;
  return commitWithTreeInRange(ctx.root, intent.baseBefore, tip, headTree);
}

async function completeMergedTask(
  ctx: LoopContext,
  taskId: string,
  mergeCommit: string | null,
): Promise<number | null> {
  await cleanupWorktree(ctx, false);
  const processed = ctx.run.processedTasks;
  if (!processed.includes(taskId)) processed.push(taskId);
  updateTask(ctx, taskId, { status: "done", reason: null });
  event(ctx, "task_done", { commit: mergeCommit, pr: ctx.run.pr, artifacts: artifactPrefix(ctx.run.sprint, taskId) }, taskId);
  resetTaskState(ctx);
  persist(ctx);
  return null;
}

async function finishGithubMerged(
  ctx: LoopContext,
  taskId: string,
  prNumber: number,
  mergeCommit: string | null,
): Promise<number | null> {
  const current = ctx.run.merge;
  const head = current?.head ?? "";
  ctx.run.pr = prNumber;
  if (current) {
    ctx.run.merge = { ...current, pr: prNumber, status: "merged", commit: mergeCommit };
  }
  updateTask(ctx, taskId, { pr: prNumber, status: "merged" });
  event(ctx, "merged", { pr: prNumber, commit: mergeCommit, head });
  persist(ctx);
  if (ctx.config.git.remote) {
    await fetchRemote(ctx.root, ctx.config.git.remote, ctx.config.git.baseBranch);
    await fastForward(ctx.root, `${ctx.config.git.remote}/${ctx.config.git.baseBranch}`);
  }
  return completeMergedTask(ctx, taskId, mergeCommit);
}

async function handleMerging(ctx: LoopContext): Promise<number | null> {
  if (!ctx.run.taskId || !ctx.brief || !ctx.run.worktree || !ctx.run.branch || !ctx.run.baseSha) {
    throw new Error("MERGING without task");
  }
  const taskId = ctx.run.taskId;
  const worktree = ctx.run.worktree;
  const branch = ctx.run.branch;
  const briefIssue = briefIntegrityIssue(ctx);
  if (briefIssue) throw new Error(briefIssue);
  await approveChecked(ctx);
  const mergeStepKey = `merge:${ctx.run.reviewRound}`;
  if (!ctx.run.currentStep || ctx.run.currentStep.key !== mergeStepKey) {
    ctx.run.currentStep = { name: "merge", key: mergeStepKey, startedAt: nowIso() };
    persist(ctx);
  }
  const gh = ctx.gh;
  if (ctx.config.github.enabled && !gh) throw new Error("GitHub mode enabled without gh client");

  const title = ctx.task?.title ?? `task ${taskId}`;
  const existing = ctx.run.merge ?? null;
  let prStateChecked = false;

  if (existing) {
    if (existing.kind === "github") {
      if (!gh) throw new Error("gh client missing");
      if (existing.status === "merged") {
        ctx.run.pr = existing.pr ?? ctx.run.pr;
        if (ctx.config.git.remote) {
          await fetchRemote(ctx.root, ctx.config.git.remote, ctx.config.git.baseBranch);
          await fastForward(ctx.root, `${ctx.config.git.remote}/${ctx.config.git.baseBranch}`);
        }
        return completeMergedTask(ctx, taskId, existing.commit ?? null);
      }
      let knownPr = existing.pr ?? ctx.run.pr;
      if (knownPr === null) knownPr = await gh.findPrByHead(branch);
      if (knownPr !== null) {
        const view = await gh.viewPr(knownPr);
        prStateChecked = true;
        if (view.state === "MERGED") {
          return finishGithubMerged(ctx, taskId, knownPr, view.mergeCommit ?? existing.commit ?? null);
        }
        if (view.state === "CLOSED") throw new Error(`PR #${knownPr} is closed without merge`);
        if (ctx.run.pr !== knownPr || ctx.run.merge?.pr !== knownPr) {
          ctx.run.pr = knownPr;
          ctx.run.merge = { ...existing, pr: knownPr };
          persist(ctx);
        }
      }
    } else {
      if (existing.status === "merged") {
        const commit = existing.commit ?? (await revParse(ctx.root, ctx.config.git.baseBranch));
        return completeMergedTask(ctx, taskId, commit);
      }
      const applied = await localMergeCommit(ctx, existing);
      if (applied) {
        ctx.run.merge = { ...existing, status: "merged", commit: applied };
        ctx.run.pr = null;
        updateTask(ctx, taskId, { pr: null, branch, status: "merged" });
        event(ctx, "merged", { pr: null, commit: applied, head: existing.head });
        persist(ctx);
        return completeMergedTask(ctx, taskId, applied);
      }
    }
  } else {
    const unexpectedChanges = (await statusPaths(worktree)).filter(
      (path) => !isTaskArtifact(path, ctx.run.sprint, taskId),
    );
    if (unexpectedChanges.length > 0) {
      throw new Error(`unexpected worktree changes after review: ${unexpectedChanges.join(", ")}`);
    }
    let baseRef = ctx.run.baseRef;
    let baseTip = await revParse(worktree, baseRef);
    if (ctx.config.git.remote) {
      await fetchRemote(ctx.root, ctx.config.git.remote, ctx.config.git.baseBranch);
      baseRef = `${ctx.config.git.remote}/${ctx.config.git.baseBranch}`;
      ctx.run.baseRef = baseRef;
      baseTip = await revParse(worktree, baseRef);
    }
    if (!baseTip) throw new Error(`base ref not found: ${baseRef}`);
    let remoteBranchSha: string | null = null;
    if (ctx.config.github.enabled && ctx.config.git.remote) {
      remoteBranchSha = await lsRemoteBranch(worktree, ctx.config.git.remote, branch);
    }
    const headBefore = await revParse(worktree, "HEAD");
    if (!headBefore || !(await isAncestor(worktree, baseTip, headBefore))) {
      if (remoteBranchSha) {
        const merge = await git(worktree, ["-c", "user.name=crew-loop", "-c", "user.email=crew-loop@localhost", "merge", "--no-edit", baseRef], true);
        if (merge.exitCode !== 0) {
          await git(worktree, ["merge", "--abort"], true);
          throw new Error(`cannot update task branch from base: ${merge.stderr.trim() || merge.stdout.trim()}`);
        }
      } else {
        await rebase(worktree, baseRef);
      }
    }
    const mergeVerifyCommand = ctx.brief.tier === "T0"
      ? ctx.config.commands.verifyT0 ?? ctx.config.commands.verify ?? ""
      : ctx.config.commands.verify ?? "";
    const mergeVerify = await verifyOnce(ctx, mergeVerifyCommand, `verify-merge-${ctx.run.reviewRound}.txt`, ctx.run.attempt);
    if (mergeVerify.stopped) {
      event(ctx, "verify_failed", { attempt: ctx.run.attempt, merge: true, stopped: true });
      return stopRun(ctx, "STOP file", "file");
    }
    if (!mergeVerify.ok) {
      event(ctx, "verify_failed", { attempt: ctx.run.attempt, merge: true, reasons: mergeVerify.reasons });
      throw new Error(`merge verify failed: ${mergeVerify.reasons.join("; ")}`);
    }
    event(ctx, "verify_passed", { attempt: ctx.run.attempt, merge: true, command: mergeVerifyCommand });
    const mergeTaskDir = ctx.store.worktreeTaskDir(worktree, ctx.run.sprint, taskId);
    sanitizeArtifacts(mergeTaskDir, [worktree, ctx.root, tmpdir()]);
    await stageAll(worktree);
    const mergePublicViolations = await checkStagedPublicRules(worktree);
    if (mergePublicViolations.length > 0) {
      throw new Error(`public check failed before merge commit: ${mergePublicViolations.join("; ")}`);
    }
    await commitStaged(worktree, `task ${taskId}: merge evidence`);
    const headSha = await revParse(worktree, "HEAD");
    if (!headSha) throw new Error("cannot resolve task HEAD after merge verify");
    const finalChanged = await changedNames(worktree, baseTip, headSha);
    const finalOwnership = checkOwnership(finalChanged, ctx.brief, ctx.run.sprint);
    if (finalOwnership.length > 0) {
      throw new Error(`final tree paths outside owns: ${finalOwnership.join(", ")}`);
    }
    const finalProtected = checkProtectedPaths(finalChanged, ctx.config);
    if (finalProtected.length > 0) {
      throw new Error(`final tree protected paths changed: ${finalProtected.join(", ")}`);
    }
    const finalSize = checkSize(await numstat(worktree, baseTip, headSha), ctx.config);
    if (!finalSize.ok) {
      throw new Error(`final tree size gate failed: ${finalSize.reasons.join("; ")}`);
    }
    const baseBefore = ctx.config.github.enabled
      ? baseTip
      : (await revParse(ctx.root, ctx.config.git.baseBranch)) ?? baseTip;
    ctx.run.merge = {
      kind: ctx.config.github.enabled ? "github" : "local",
      taskId,
      head: headSha,
      baseBefore,
      branch,
      pr: ctx.run.pr,
      title,
      status: "pending",
      commit: null,
    };
    persist(ctx);
  }

  const intent = ctx.run.merge;
  if (!intent) throw new Error("merge intent missing");
  const headSha = intent.head;
  let prNumber = intent.pr ?? ctx.run.pr;

  if (ctx.config.github.enabled) {
    if (!gh) throw new Error("gh client missing");
    const remote = ctx.config.git.remote;
    if (!remote) throw new Error("github mode requires remote");
    const remoteBranchSha = await lsRemoteBranch(worktree, remote, branch);
    if (remoteBranchSha) {
      if (remoteBranchSha !== headSha && !(await isAncestor(worktree, remoteBranchSha, headSha))) {
        throw new Error("remote task branch diverged; force push is forbidden");
      }
    }
    if (remoteBranchSha !== headSha) {
      await pushBranch(worktree, remote, branch);
    }
    const bodyFile = join(ctx.store.runLogDir(ctx.run.id, taskId), "pr-body.md");
    atomicWriteFileSync(bodyFile, prBody(ctx));
    if (prNumber === null) {
      prNumber = await gh.findPrByHead(branch);
    }
    if (prNumber !== null && !prStateChecked) {
      const view = await gh.viewPr(prNumber);
      if (view.state === "MERGED") {
        return finishGithubMerged(ctx, taskId, prNumber, view.mergeCommit);
      }
      if (view.state === "CLOSED") throw new Error(`PR #${prNumber} is closed without merge`);
    }
    if (prNumber === null) {
      prNumber = await gh.createPr({
        base: ctx.config.git.baseBranch,
        head: branch,
        title: intent.title,
        bodyFile,
        labels: [ctx.config.github.reviewedLabel],
      });
      ctx.run.pr = prNumber;
      ctx.run.merge = { ...intent, pr: prNumber };
      updateTask(ctx, taskId, { pr: prNumber, branch, status: "approved" });
      event(ctx, "pr_opened", { pr: prNumber, head: headSha });
      persist(ctx);
    } else {
      await gh.updatePr(prNumber, { title: intent.title, bodyFile });
      ctx.run.pr = prNumber;
      ctx.run.merge = { ...intent, pr: prNumber };
      updateTask(ctx, taskId, { pr: prNumber, branch });
      event(ctx, "pr_updated", { pr: prNumber, head: headSha });
      persist(ctx);
    }
    await gh.addLabel(prNumber, ctx.config.github.reviewedLabel);
    if (ctx.config.github.waitChecks) {
      const checks = await gh.waitChecks(
        prNumber,
        ctx.config.github.checkTimeoutMinutes,
        ctx.config.github.checkPollSeconds,
        () => pendingStopRequest(ctx) !== null,
      );
      if (checks.stopped) {
        const stop = pendingStopRequest(ctx);
        if (stop) {
          if (stop.source === "stop-command") {
            rmSync(join(ctx.store.runDir(ctx.run.id), "stop.request"), { force: true });
          }
          return stopRun(ctx, stop.reason, stop.source);
        }
      }
      if (checks.failed) {
        ctx.run.ciRedCycles += 1;
        event(ctx, "checks_failed", { pr: prNumber, detail: checks.detail, cycles: ctx.run.ciRedCycles });
        ctx.run.lastError = `CI checks failed: ${checks.detail}`;
        if (ctx.run.ciRedCycles >= effectiveLimit(ctx, "ciRedCycles")) {
          return handleLimit(ctx, "ci_red");
        }
        const extensions = ctx.run.extensions ?? emptyExtensions();
        extensions.attempts += 1;
        extensions.reviewRounds += 1;
        ctx.run.extensions = extensions;
        event(ctx, "limit_extended", {
          reason: "ci_red",
          granted: { attempts: 1, reviewRounds: 1 },
          extensions: { ...extensions },
        });
        updateTask(ctx, taskId, { status: "changes_requested", reason: ctx.run.lastError });
        setPhase(ctx, "FIXING");
        persist(ctx);
        return null;
      }
      if (!checks.ok) {
        event(ctx, "checks_pending", { pr: prNumber, detail: checks.detail });
        ctx.run.lastError = `CI checks pending: ${checks.detail}`;
        return pauseRun(ctx, "ci_pending", { pr: prNumber, detail: checks.detail });
      }
      event(ctx, "checks_passed", { pr: prNumber, detail: checks.detail });
    }
    const view = await gh.viewPr(prNumber);
    let mergeCommit: string | null;
    if (view.state !== "MERGED") {
      await gh.mergeSquash(prNumber, headSha);
      const after = await gh.viewPr(prNumber);
      if (after.state !== "MERGED") throw new Error(`PR #${prNumber} is not merged after merge command`);
      mergeCommit = after.mergeCommit;
    } else {
      mergeCommit = view.mergeCommit;
    }
    return finishGithubMerged(ctx, taskId, prNumber, mergeCommit);
  }

  const mainBranch = await currentBranch(ctx.root);
  if (mainBranch !== ctx.config.git.baseBranch) {
    throw new Error(`local merge requires ${ctx.config.git.baseBranch} checked out in main worktree, got ${mainBranch}`);
  }
  const mergeCommit = await squashMergeLocal(ctx.root, branch, `task ${taskId}: ${intent.title}`);
  ctx.run.merge = { ...intent, status: "merged", commit: mergeCommit };
  updateTask(ctx, taskId, { pr: null, branch, status: "merged" });
  event(ctx, "merged", { pr: null, commit: mergeCommit, head: headSha });
  persist(ctx);
  return completeMergedTask(ctx, taskId, mergeCommit);
}

async function step(ctx: LoopContext): Promise<number | null> {
  const stopFile = join(ctx.store.scrumDir, "STOP");
  if (existsSync(stopFile)) {
    return stopRun(ctx, "STOP file", "file");
  }
  const stopRequest = join(ctx.store.runDir(ctx.run.id), "stop.request");
  if (existsSync(stopRequest)) {
    const reason = readTextIfExists(stopRequest)?.trim() || "soft stop";
    rmSync(stopRequest, { force: true });
    return stopRun(ctx, `soft stop: ${reason}`, "stop-command");
  }
  const budget = budgetThresholdExceeded(ctx);
  if (budget) {
    event(ctx, "budget_paused", { reason: budget });
    return pauseRun(ctx, "budget", { detail: budget }, EXIT.BUDGET);
  }
  if (!ctx.run.taskId) {
    if (ctx.run.maxTasks !== null && ctx.run.processedTasks.length >= ctx.run.maxTasks) {
      return finishRun(ctx);
    }
    return selectTask(ctx);
  }
  if (ctx.run.taskStartedAt) {
    if (activeTaskMs(ctx.run) > ctx.config.limits.maxTaskMinutes * 60_000) {
      return handleLimit(ctx, "task_timeout");
    }
  }
  switch (ctx.run.phase) {
    case "PREPARING":
      return prepareTask(ctx);
    case "WORKING":
    case "FIXING":
      return handleWorkerPhase(ctx, ctx.run.phase);
    case "VERIFYING":
      return handleVerifying(ctx);
    case "REVIEWING":
      return handleReviewing(ctx);
    case "MERGING":
      return handleMerging(ctx);
    default:
      throw new Error(`unknown phase: ${String(ctx.run.phase)}`);
  }
}

async function prepareTask(ctx: LoopContext): Promise<number | null> {
  if (!ctx.run.taskId || !ctx.brief) throw new Error("PREPARING without task");
  const taskId = ctx.run.taskId;
  const taskDir = ctx.store.taskDir(ctx.run.sprint, taskId);
  if (!existsSync(join(taskDir, "brief.md"))) throw new Error(`brief.md not found in task directory for ${taskId}`);
  if (!ctx.run.worktree) {
    let baseRef = ctx.run.baseRef;
    if (ctx.config.git.remote) {
      if (!(await remoteExists(ctx.root, ctx.config.git.remote))) {
        throw new Error(`git remote not found: ${ctx.config.git.remote}`);
      }
      await fetchRemote(ctx.root, ctx.config.git.remote, ctx.config.git.baseBranch);
      baseRef = `${ctx.config.git.remote}/${ctx.config.git.baseBranch}`;
    }
    const baseSha = await revParse(ctx.root, baseRef);
    if (!baseSha) throw new Error(`base ref not found: ${baseRef}`);
    const branch = `${ctx.config.git.branchPrefix}${taskId}-${ctx.brief.slug}`;
    const worktree = resolve(ctx.root, ctx.config.git.worktreeDir, `${taskId}-${ctx.brief.slug}`);
    const list = await listWorktrees(ctx.root);
    const existingWorktree = list.find((entry) => resolve(entry.path) === worktree);
    if (existingWorktree) {
      if (existingWorktree.branch !== branch) {
        throw new Error(`worktree ${worktree} is on unexpected branch ${existingWorktree.branch ?? "detached"}`);
      }
    } else {
      await worktreeAdd(ctx.root, worktree, baseRef, branch);
    }
    ctx.run.baseRef = baseRef;
    ctx.run.baseSha = baseSha;
    ctx.run.branch = branch;
    ctx.run.worktree = worktree;
    updateTask(ctx, taskId, { branch, status: "claimed" });
    const targetTaskDir = ctx.store.worktreeTaskDir(worktree, ctx.run.sprint, taskId);
    ensureDir(join(targetTaskDir, "evidence"));
    const briefContent = readFileSync(join(taskDir, "brief.md"));
    ctx.run.briefHash = sha256(briefContent.toString("utf8"));
    atomicWriteFileSync(join(targetTaskDir, "brief.md"), briefContent);
    persist(ctx);
  }
  const worktree = ctx.run.worktree;
  for (let index = 0; index < ctx.config.commands.setup.length; index += 1) {
    const command = ctx.config.commands.setup[index] ?? "";
    const result = await runProcess({
      command,
      shell: true,
      cwd: worktree,
      env: sanitizedEnv(),
      timeoutMs: ctx.config.limits.commandTimeoutMinutes * 60_000,
      shouldStop: shouldStopFile(ctx.store),
      stdoutPath: join(ctx.store.runLogDir(ctx.run.id, taskId), `setup-${index}.stdout.log`),
      stderrPath: join(ctx.store.runLogDir(ctx.run.id, taskId), `setup-${index}.stderr.log`),
    });
    if (result.stopped) return stopRun(ctx, "STOP file", "file");
    if (result.error || result.timedOut || result.exitCode !== 0) {
      throw new Error(`setup command ${index + 1} failed: ${result.error ?? (result.timedOut ? "timeout" : `exit ${String(result.exitCode)}`)}`);
    }
  }
  const change = ctx.brief.change;
  const openspecEnabled = ctx.config.openspec.enabled === true ||
    (ctx.config.openspec.enabled === "auto" && existsSync(join(worktree, "openspec")));
  if (!change.startsWith("No spec change:") && openspecEnabled) {
    const result = await runProcess({
      command: ctx.config.openspec.binary,
      args: ["validate", change, "--strict", "--json"],
      cwd: worktree,
      env: sanitizedEnv(),
      timeoutMs: ctx.config.limits.commandTimeoutMinutes * 60_000,
      shouldStop: shouldStopFile(ctx.store),
    });
    atomicWriteFileSync(
      join(ctx.store.runLogDir(ctx.run.id, taskId), "openspec-prepare.log"),
      `${result.stdout}${result.stderr}`,
    );
    if (result.stopped) return stopRun(ctx, "STOP file", "file");
    if (result.error || result.timedOut || result.exitCode !== 0) {
      throw new Error(`openspec validate ${change} --strict failed: ${result.stderr || result.stdout || result.error || "exit " + String(result.exitCode)}`);
    }
  }
  setPhase(ctx, "WORKING");
  persist(ctx);
  return null;
}

export async function runLoop(root: string, config: LoopConfig, options: LoopOptions): Promise<number> {
  const store = new Store(root);
  const state = store.readState();
  const board = store.readBoard();
  const resumeId = options.resumeRunId;
  let run: RunState;
  let resumed = false;
  if (resumeId) {
    run = store.readRunState(resumeId);
    if (["finished", "failed", "escalated"].includes(run.status)) {
      throw new Error(`run ${resumeId} is ${run.status} and cannot be resumed`);
    }
    if (existsSync(join(store.scrumDir, "STOP"))) {
      throw new Error(".scrum/STOP exists; remove it before resume");
    }
    if (run.pause?.reason === "question" && !run.resumeAfterQuestion) {
      throw new Error(`run ${resumeId} is waiting for answer to question ${run.pause.questionId}`);
    }
    if (state.active_run && state.active_run !== run.id) {
      throw new Error(`another run is active: ${state.active_run}`);
    }
    resumed = true;
  } else {
    if (state.active_run) {
      throw new Error(`active run exists: ${state.active_run}; use crew-loop resume or stop`);
    }
    const id = makeRunId();
    run = newRunState(id, options.sprint, config, options.maxTasks ?? null);
    state.phase = "BUILDING";
    state.sprint = options.sprint;
    state.active_run = id;
    state.stop = false;
    state.human_gate = null;
  }
  ensureRunCompat(run);
  store.acquireRunLock(run.id);
  const ctx: LoopContext = {
    store,
    root,
    config,
    runner: createRunner(config),
    gh: config.github.enabled ? new GitHubClient(config.github.binary, root) : null,
    run,
    state,
    board,
    task: run.taskId ? board.tasks.find((task) => task.id === run.taskId) ?? null : null,
    brief: null,
    requestedTask: resumed ? undefined : options.taskId,
    replayingStep: Boolean(resumed && run.currentStep),
  };
  try {
    store.initControlFiles();
    await ensureGitExclude(root, [
      ".scrum/runs/",
      ".scrum/locks/",
      `${config.git.worktreeDir.replace(/\/+$/, "")}/`,
      ".scrum/STOP",
    ]);
    if (resumed) {
      ensureRunCompat(ctx.run);
      const previousPause = ctx.run.pause;
      const resumeReason = options.resumeReason ?? previousPause?.reason ?? "manual";
      const resumeSource = options.resumeSource ?? "resume";
      const extensions = ctx.run.extensions ?? emptyExtensions();
      const granted: Record<string, number> = {};
      const grant = (key: "attempts" | "reviewRounds" | "ciRedCycles"): void => {
        extensions[key] += 1;
        granted[key] = (granted[key] ?? 0) + 1;
      };
      ctx.run.status = "running";
      ctx.run.pause = null;
      const hadTask = Boolean(ctx.run.taskId);
      if (hadTask) {
        ctx.run.taskActiveMs = 0;
        ctx.run.taskActiveSince = nowIso();
        extensions.windows += 1;
      }
      if (resumeReason === "attempts") {
        grant("attempts");
        if (["WORKING", "VERIFYING", "REVIEWING", "FIXING"].includes(ctx.run.phase ?? "")) {
          ctx.run.phase = "FIXING";
        }
      } else if (resumeReason === "review_rounds") {
        grant("reviewRounds");
        grant("attempts");
        if (ctx.run.phase === "REVIEWING" || ctx.run.phase === "WORKING") {
          ctx.run.phase = "FIXING";
        }
      } else if (resumeReason === "ci_red") {
        grant("ciRedCycles");
        grant("attempts");
        grant("reviewRounds");
        if (ctx.run.phase === "MERGING" || ctx.run.phase === "REVIEWING") {
          ctx.run.phase = "FIXING";
        }
      }
      ctx.run.extensions = extensions;
      if (ctx.run.taskId && !ctx.brief) {
        const task = store.readBoard().tasks.find((entry) => entry.id === ctx.run.taskId);
        if (task) {
          ctx.task = task;
          ctx.brief = store.loadBrief(task, ctx.run.sprint);
        }
      }
      const currentConfigHash = configHash(config);
      if (ctx.run.configHash !== currentConfigHash) {
        const previousConfigHash = ctx.run.configHash;
        ctx.run.configHash = currentConfigHash;
        event(ctx, "config_changed", {
          changed: true,
          previousHash: previousConfigHash,
          currentHash: currentConfigHash,
        });
      }
      event(ctx, "run_resumed", {
        reason: resumeReason,
        source: resumeSource,
        pauseReason: previousPause?.reason ?? null,
        questionId: previousPause?.questionId ?? null,
        windowExtended: hadTask,
        windowMinutes: hadTask ? ctx.config.limits.maxTaskMinutes : null,
        granted,
        extensions: { ...extensions },
      });
      if (Object.keys(granted).length > 0) {
        event(ctx, "limit_extended", {
          reason: resumeReason,
          granted,
          extensions: { ...extensions },
        });
      }
      persist(ctx);
    } else {
      event(ctx, "run_started", { sprint: options.sprint, maxTasks: options.maxTasks ?? null });
      persist(ctx);
    }
    while (true) {
      const result = await step(ctx);
      if (result !== null) return result;
    }
  } catch (error) {
    if (error instanceof LockError) throw error;
    try {
      return await escalateRun(ctx, errorMessage(error));
    } catch {
      throw error;
    }
  } finally {
    store.releaseLock(ctx.run.id);
  }
}
