import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRunner } from "./adapters.ts";
import type { BoardFile, BoardTask, BriefMeta, LoopConfig, RunState, StateFile } from "./types.ts";
import { Store, LockError, ACTIVE_TASK_STATUSES } from "./store.ts";
import {
  ensureGitExclude,
  fetchRemote,
  listWorktrees,
  remoteExists,
  revParse,
  worktreeAdd,
} from "./git.ts";
import { GitHubClient } from "./github.ts";
import { configHash } from "./config.ts";
import { EXIT } from "./loop-context.ts";
import type { LoopContext, LoopOptions } from "./loop-context.ts";
import { handleMerging } from "./loop-merge.ts";
import { checkTaskQuestion, workerPrompt } from "./loop-prompts.ts";
import { handleReviewing, handleVerifying } from "./loop-review.ts";
import {
  activeTaskMs,
  approvalForTask,
  budgetThresholdExceeded,
  effectiveLimit,
  emptyExtensions,
  ensureRunCompat,
  escalateRun,
  event,
  existingReviewRound,
  finishRun,
  handleLimit,
  makeRunId,
  newRunState,
  pauseRun,
  persist,
  runAgent,
  setPhase,
  shouldStopFile,
  stopRun,
  updateTask,
} from "./loop-support.ts";
import { runProcess, sanitizedEnv } from "./process.ts";
import {
  atomicWriteFileSync,
  ensureDir,
  errorMessage,
  nowIso,
  padSprint,
  readTextIfExists,
  sha256,
} from "./util.ts";

export { EXIT };
export type { LoopOptions };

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
    const postBudget = budgetThresholdExceeded(ctx);
    if (postBudget) {
      event(ctx, "budget_paused", { reason: postBudget, phase: "VERIFYING" });
      setPhase(ctx, "VERIFYING");
      return pauseRun(ctx, "budget", { detail: postBudget }, EXIT.BUDGET);
    }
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
