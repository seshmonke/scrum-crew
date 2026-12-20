import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ReviewMeta } from "./types.ts";
import { EXIT } from "./loop-context.ts";
import type { LoopContext } from "./loop-context.ts";
import {
  artifactPrefix,
  changedTestFiles,
  checkArtifacts,
  checkOwnership,
  checkProtectedPaths,
  checkSize,
  runRedProbe,
  sanitizeArtifacts,
  sanitizeLocalPaths,
  validateReviewFile,
  verifyEvidenceText,
} from "./gates.ts";
import { changedNames, commitStaged, numstat, revParse, stageAll } from "./git.ts";
import { reviewPrompt } from "./loop-prompts.ts";
import {
  briefIntegrityIssue,
  budgetThresholdExceeded,
  checkStagedPublicRules,
  effectiveLimit,
  event,
  handleLimit,
  pauseRun,
  persist,
  runAgent,
  setPhase,
  shouldStopFile,
  stopRun,
  updateTask,
} from "./loop-support.ts";
import { runProcess, sanitizedEnv } from "./process.ts";
import { parseReview } from "./schemas.ts";
import { planReviewScope, severityCounts } from "./review-scope.ts";
import { atomicWriteFileSync, nowIso, padSprint, toPosix } from "./util.ts";

export async function verifyOnce(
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

export async function handleVerifying(ctx: LoopContext): Promise<number | null> {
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

export async function handleReviewing(ctx: LoopContext): Promise<number | null> {
  if (!ctx.run.taskId || !ctx.brief || !ctx.run.worktree || ctx.run.reviewRound < 1) {
    throw new Error("REVIEWING without task or round");
  }
  const taskId = ctx.run.taskId;
  const round = ctx.run.reviewRound;
  const worktree = ctx.run.worktree;
  const primary = await runReviewSession(ctx, false);
  if (primary !== null) return primary;
  const primaryReview = ctx.lastReview;
  if (!primaryReview) throw new Error("reviewer did not produce a validated artifact");
  const primaryMeta = primaryReview.meta;
  event(ctx, "review_verdict", {
    verdict: primaryMeta.verdict,
    round,
    reviewer: primaryMeta.reviewer,
    head: primaryMeta.head,
    scope: primaryReview.plan.scope,
    previousHead: primaryReview.plan.previousHead,
    deltaLines: primaryReview.plan.deltaLines,
    role: "reviewer",
    model: primaryReview.model,
    sprint: ctx.run.sprint,
    blocking: primaryMeta.blocking.length,
    severity: severityCounts(primaryMeta.blocking),
    durationMs: primaryReview.durationMs,
    usage: primaryReview.usage,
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
    const securityReview = ctx.lastReview;
    if (!securityReview) throw new Error("security reviewer did not produce a validated artifact");
    const securityMeta = securityReview.meta;
    event(ctx, "review_verdict", {
      verdict: securityMeta.verdict,
      round,
      reviewer: securityMeta.reviewer,
      head: securityMeta.head,
      scope: securityReview.plan.scope,
      previousHead: securityReview.plan.previousHead,
      deltaLines: securityReview.plan.deltaLines,
      role: "security",
      model: securityReview.model,
      sprint: ctx.run.sprint,
      security: true,
      blocking: securityMeta.blocking.length,
      severity: severityCounts(securityMeta.blocking),
      durationMs: securityReview.durationMs,
      usage: securityReview.usage,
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
  const postBudget = budgetThresholdExceeded(ctx);
  if (postBudget) {
    event(ctx, "budget_paused", { reason: postBudget, phase: "MERGING" });
    return pauseRun(ctx, "budget", { detail: postBudget }, EXIT.BUDGET);
  }
  persist(ctx);
  return null;
}

export async function runReviewSession(ctx: LoopContext, security: boolean): Promise<number | null> {
  if (!ctx.run.taskId || !ctx.run.worktree || ctx.run.reviewRound < 1) throw new Error("review without task");
  const taskId = ctx.run.taskId;
  const round = ctx.run.reviewRound;
  const worktree = ctx.run.worktree;
  const agent = security
    ? ctx.config.agent.opencode.securityReviewerAgent
    : ctx.config.agent.opencode.reviewerAgent;
  const key = `${security ? "security" : "reviewer"}:${round}`;
  const model = security ? ctx.config.agent.opencode.securityReviewerModel : ctx.config.agent.opencode.reviewerModel;
  const head = await revParse(worktree, "HEAD");
  if (!head || !/^[0-9a-f]{40}$/.test(head)) throw new Error("cannot resolve full HEAD before review");
  const plan = await planReviewScope(ctx, security, head);
  event(ctx, "review_started", {
    round,
    security,
    reviewer: agent,
    role: security ? "security" : "reviewer",
    model,
    head,
    scope: plan.scope,
    previousHead: plan.previousHead,
    deltaLines: plan.deltaLines,
    changedFiles: plan.changedFiles.length,
    fallbackReason: plan.fallbackReason,
  });
  const startedAt = Date.now();
  const result = await runAgent(ctx, {
    cwd: worktree,
    role: security ? "security" : "reviewer",
    key,
    agent,
    model,
    sessionId: null,
    prompt: reviewPrompt(ctx, security, plan),
    logDir: ctx.store.runLogDir(ctx.run.id, taskId),
  });
  const durationMs = Date.now() - startedAt;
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
    head,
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
      head,
    });
  } else {
    atomicWriteFileSync(mainReview, source);
  }
  rmSync(worktreeReview, { force: true });
  ctx.store.checkpointTask(ctx.run.id, taskId, ctx.store.worktreeTaskDir(worktree, ctx.run.sprint, taskId));
  ctx.lastReviewMeta = finalMeta;
  ctx.lastReview = {
    meta: finalMeta,
    plan,
    reviewer: agent,
    model,
    security,
    durationMs,
    usage: result.usage,
  };
  return null;
}

export async function approveChecked(ctx: LoopContext): Promise<string> {
  if (!ctx.run.taskId || !ctx.brief || ctx.run.reviewRound < 1) {
    throw new Error("merge without approved review");
  }
  const round = ctx.run.reviewRound;
  const check = (security: boolean): ReviewMeta => {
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
    if (!meta.head) throw new Error(`review ${toPosix(path)} has no head; legacy review cannot be merged`);
    if (meta.verdict !== "APPROVE") throw new Error(`review ${toPosix(path)} is not APPROVE`);
    return meta;
  };
  const primary = check(false);
  const security = ctx.config.gates.securityReviewTiers.includes(ctx.brief.tier) ? check(true) : null;
  if (security && security.head !== primary.head) {
    throw new Error(`security review head ${security.head} != primary review head ${primary.head}`);
  }
  const reviewedHead = primary.head as string;
  if (!ctx.run.worktree) throw new Error("merge without worktree");
  if (!(await revParse(ctx.run.worktree, reviewedHead))) {
    throw new Error(`reviewed commit is missing from repository: ${reviewedHead}`);
  }
  return reviewedHead;
}
