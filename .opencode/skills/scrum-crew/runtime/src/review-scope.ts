import { existsSync, readFileSync } from "node:fs";
import type { LoopContext } from "./loop-context.ts";
import type { ReviewFinding, ReviewMeta } from "./types.ts";
import { artifactPrefix } from "./gates.ts";
import { changedNames, isAncestor, numstat, revParse } from "./git.ts";
import { parseReview } from "./schemas.ts";
import { matchesAny } from "./util.ts";

export type ReviewScope = "full" | "delta";

export interface ReviewScopePlan {
  scope: ReviewScope;
  head: string;
  previousHead: string | null;
  previousRound: number | null;
  previousReviewPath: string | null;
  previousVerdict: ReviewMeta["verdict"] | null;
  previousFindings: ReviewFinding[];
  changedFiles: string[];
  deltaLines: number | null;
  stats: { files: number; additions: number; deletions: number } | null;
  fallbackReason: string | null;
}

export function severityCounts(findings: ReviewFinding[]): Record<"P0" | "P1" | "P2" | "P3", number> {
  const counts = { P0: 0, P1: 0, P2: 0, P3: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

export async function planReviewScope(
  ctx: LoopContext,
  security: boolean,
  head: string,
): Promise<ReviewScopePlan> {
  const taskId = ctx.run.taskId ?? "";
  const round = ctx.run.reviewRound;
  const plan: ReviewScopePlan = {
    scope: "full",
    head,
    previousHead: null,
    previousRound: null,
    previousReviewPath: null,
    previousVerdict: null,
    previousFindings: [],
    changedFiles: [],
    deltaLines: null,
    stats: null,
    fallbackReason: "round 1",
  };
  if (round < 2) return plan;
  let previousRound = 0;
  let previousPath = "";
  for (let candidate = round - 1; candidate >= 1; candidate -= 1) {
    const path = ctx.store.reviewPath(ctx.run.sprint, taskId, candidate, security);
    if (existsSync(path)) {
      previousRound = candidate;
      previousPath = path;
      break;
    }
  }
  if (previousRound === 0) {
    plan.fallbackReason = "previous review artifact missing";
    return plan;
  }
  plan.previousRound = previousRound;
  plan.previousReviewPath = ctx.store.reviewRelativePath(ctx.run.sprint, taskId, previousRound, security);
  let previous: ReviewMeta;
  try {
    previous = parseReview(readFileSync(previousPath, "utf8")).meta;
  } catch {
    plan.fallbackReason = "previous review artifact invalid";
    return plan;
  }
  plan.previousVerdict = previous.verdict;
  plan.previousFindings = previous.blocking;
  if (!previous.head) {
    plan.fallbackReason = "previous review has no head (legacy)";
    return plan;
  }
  plan.previousHead = previous.head;
  const worktree = ctx.run.worktree;
  if (!worktree) {
    plan.fallbackReason = "worktree missing";
    return plan;
  }
  if (!(await revParse(worktree, previous.head))) {
    plan.fallbackReason = "previous head commit is missing";
    return plan;
  }
  if (!(await isAncestor(worktree, previous.head, head))) {
    plan.fallbackReason = "previous head is not an ancestor of current head";
    return plan;
  }
  const excluded = artifactPrefix(ctx.run.sprint, taskId);
  const names = (await changedNames(worktree, previous.head, head)).filter((path) => !path.startsWith(excluded));
  plan.changedFiles = names;
  const entries = (await numstat(worktree, previous.head, head)).filter((entry) => {
    if (entry.path.startsWith(excluded)) return false;
    const policy = ctx.config.gates.sizePolicy;
    return matchesAny(entry.path, policy.include) && !matchesAny(entry.path, policy.exclude);
  });
  const additions = entries.reduce((sum, entry) => sum + entry.additions, 0);
  const deletions = entries.reduce((sum, entry) => sum + entry.deletions, 0);
  plan.stats = { files: entries.length, additions, deletions };
  plan.deltaLines = additions + deletions;
  if (ctx.config.review.rereviewScope === "full") {
    plan.fallbackReason = "review.rereviewScope is full";
    return plan;
  }
  if (plan.deltaLines > ctx.config.review.fullRereviewThresholdLines) {
    plan.fallbackReason = `delta ${plan.deltaLines} exceeds threshold ${ctx.config.review.fullRereviewThresholdLines}`;
    return plan;
  }
  plan.scope = "delta";
  plan.fallbackReason = null;
  return plan;
}
