import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MergeIntent } from "./types.ts";
import type { LoopContext } from "./loop-context.ts";
import {
  artifactPrefix,
  checkOwnership,
  checkProtectedPaths,
  checkSize,
  isTaskArtifact,
  sanitizeArtifacts,
} from "./gates.ts";
import {
  changedNames,
  commitStaged,
  commitWithTreeInRange,
  currentBranch,
  diffFingerprint,
  fastForward,
  fetchRemote,
  git,
  isAncestor,
  lsRemoteBranch,
  mergeBase,
  numstat,
  pushBranch,
  rebase,
  revParse,
  squashMergeLocal,
  stageAll,
  statusPaths,
  treeHash,
} from "./git.ts";
import { approveChecked, verifyOnce } from "./loop-review.ts";
import {
  briefIntegrityIssue,
  checkStagedPublicRules,
  cleanupWorktree,
  effectiveLimit,
  emptyExtensions,
  event,
  handleLimit,
  pauseRun,
  pendingStopRequest,
  persist,
  resetTaskState,
  setPhase,
  stopRun,
  updateTask,
} from "./loop-support.ts";
import { atomicWriteFileSync, nowIso, padSprint } from "./util.ts";

export function prBody(ctx: LoopContext): string {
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

export async function localMergeCommit(ctx: LoopContext, intent: MergeIntent): Promise<string | null> {
  const tip = await revParse(ctx.root, ctx.config.git.baseBranch);
  if (!tip || tip === intent.baseBefore) return null;
  const headTree = await treeHash(ctx.root, intent.head);
  if (!headTree) return null;
  if ((await treeHash(ctx.root, tip)) === headTree) return tip;
  return commitWithTreeInRange(ctx.root, intent.baseBefore, tip, headTree);
}

export async function completeMergedTask(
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

export async function finishGithubMerged(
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

async function invalidateReview(
  ctx: LoopContext,
  taskId: string,
  reason: string,
  expectedHead: string,
  currentHead: string,
): Promise<number | null> {
  ctx.run.merge = null;
  ctx.run.currentStep = null;
  ctx.run.lastError = `review invalidated: ${reason}`;
  updateTask(ctx, taskId, { status: "changes_requested", reason: ctx.run.lastError });
  event(ctx, "review_invalidated", {
    reason,
    expectedHead,
    currentHead,
    round: ctx.run.reviewRound,
  });
  if (ctx.run.attempt >= effectiveLimit(ctx, "attempts")) return handleLimit(ctx, "attempts");
  setPhase(ctx, "FIXING");
  persist(ctx);
  return null;
}

export async function handleMerging(ctx: LoopContext): Promise<number | null> {
  if (!ctx.run.taskId || !ctx.brief || !ctx.run.worktree || !ctx.run.branch || !ctx.run.baseSha) {
    throw new Error("MERGING without task");
  }
  const taskId = ctx.run.taskId;
  const worktree = ctx.run.worktree;
  const branch = ctx.run.branch;
  const briefIssue = briefIntegrityIssue(ctx);
  if (briefIssue) throw new Error(briefIssue);
  const reviewedHead = await approveChecked(ctx);
  const reviewExclusions = [artifactPrefix(ctx.run.sprint, taskId)];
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
    if (existing.status !== "merged" && existing.reviewHead && existing.reviewHead !== reviewedHead) {
      return invalidateReview(
        ctx,
        taskId,
        "merge intent was created for another reviewed head",
        reviewedHead,
        (await revParse(worktree, "HEAD")) ?? existing.head,
      );
    }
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
    const reviewedBase = await mergeBase(worktree, reviewedHead, baseTip);
    if (!reviewedBase) throw new Error(`cannot find merge base for reviewed head ${reviewedHead}`);
    const reviewedFingerprint = await diffFingerprint(worktree, reviewedBase, reviewedHead, reviewExclusions);
    const checkReviewedContent = async (currentBase: string, currentHead: string): Promise<boolean> => {
      const currentFingerprint = await diffFingerprint(worktree, currentBase, currentHead, reviewExclusions);
      if (currentFingerprint === reviewedFingerprint) return true;
      await invalidateReview(
        ctx,
        taskId,
        "content changed after review",
        reviewedHead,
        currentHead,
      );
      return false;
    };
    const headBefore = await revParse(worktree, "HEAD");
    if (!headBefore) throw new Error("cannot resolve task HEAD before merge");
    if (!(await checkReviewedContent(reviewedBase, headBefore))) return null;
    let remoteBranchSha: string | null = null;
    if (ctx.config.github.enabled && ctx.config.git.remote) {
      remoteBranchSha = await lsRemoteBranch(worktree, ctx.config.git.remote, branch);
    }
    if (!(await isAncestor(worktree, baseTip, headBefore))) {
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
    const headAfterBaseSync = await revParse(worktree, "HEAD");
    if (!headAfterBaseSync) throw new Error("cannot resolve task HEAD after base sync");
    if (!(await checkReviewedContent(baseTip, headAfterBaseSync))) return null;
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
    if (!(await checkReviewedContent(baseTip, headSha))) return null;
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
      reviewHead: reviewedHead,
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
          ctx.run.merge = null;
          return handleLimit(ctx, "ci_red");
        }
        ctx.run.merge = null;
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
