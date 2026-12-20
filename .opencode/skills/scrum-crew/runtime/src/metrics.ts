import { existsSync, readFileSync } from "node:fs";
import type { Store } from "./store.ts";
import { toPosix } from "./util.ts";

type Severity = "P0" | "P1" | "P2" | "P3";

export interface ReviewMetrics {
  total: number;
  byRole: { reviewer: number; security: number; other: number };
  byScope: { full: number; delta: number; unknown: number };
  approved: number;
  requestChanges: number;
  requestChangesShare: number | null;
  blocking: { P0: number; P1: number; P2: number; P3: number; total: number };
  severityKnown: number;
  durationMs: number;
  durationSamples: number;
  usage: {
    tokens: number;
    costUsd: number;
    tokensSamples: number;
    costSamples: number;
    missing: number;
  };
}

export interface SprintMetrics {
  sprint: number;
  runs: {
    count: number;
    tokens: number;
    costUsd: number;
    usageMissing: number;
  };
  reviews: ReviewMetrics & {
    reviewCostShare: number | null;
    reviewTokenShare: number | null;
  };
  byTask: Record<string, ReviewMetrics>;
}

interface RawEvent {
  run?: unknown;
  task?: unknown;
  type?: unknown;
  data?: unknown;
}

function emptyReviewMetrics(): ReviewMetrics {
  return {
    total: 0,
    byRole: { reviewer: 0, security: 0, other: 0 },
    byScope: { full: 0, delta: 0, unknown: 0 },
    approved: 0,
    requestChanges: 0,
    requestChangesShare: null,
    blocking: { P0: 0, P1: 0, P2: 0, P3: 0, total: 0 },
    severityKnown: 0,
    durationMs: 0,
    durationSamples: 0,
    usage: { tokens: 0, costUsd: 0, tokensSamples: 0, costSamples: 0, missing: 0 },
  };
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addReview(metrics: ReviewMetrics, event: RawEvent): void {
  const data = isRecord(event.data) ? event.data : {};
  metrics.total += 1;
  const role = data.security === true || data.role === "security"
    ? "security"
    : data.role === "reviewer"
      ? "reviewer"
      : "other";
  metrics.byRole[role] += 1;
  const scope = data.scope === "full" || data.scope === "delta" ? data.scope : "unknown";
  metrics.byScope[scope] += 1;
  if (data.verdict === "APPROVE") metrics.approved += 1;
  if (data.verdict === "REQUEST_CHANGES") metrics.requestChanges += 1;
  const blocking = num(data.blocking);
  metrics.blocking.total += blocking ?? 0;
  if (isRecord(data.severity)) {
    metrics.severityKnown += 1;
    for (const severity of ["P0", "P1", "P2", "P3"] as Severity[]) {
      metrics.blocking[severity] += num(data.severity[severity]) ?? 0;
    }
  }
  const duration = num(data.durationMs);
  if (duration !== null && duration >= 0) {
    metrics.durationMs += duration;
    metrics.durationSamples += 1;
  }
  const usage = isRecord(data.usage) ? data.usage : null;
  const tokens = usage ? num(usage.tokens) : null;
  const cost = usage ? num(usage.costUsd) : null;
  if (usage && (tokens !== null || cost !== null)) {
    if (tokens !== null) {
      metrics.usage.tokens += tokens;
      metrics.usage.tokensSamples += 1;
    }
    if (cost !== null) {
      metrics.usage.costUsd += cost;
      metrics.usage.costSamples += 1;
    }
  } else {
    metrics.usage.missing += 1;
  }
  metrics.requestChangesShare = metrics.total > 0 ? metrics.requestChanges / metrics.total : null;
}

function finalize(metrics: ReviewMetrics): ReviewMetrics {
  metrics.requestChangesShare = metrics.total > 0 ? metrics.requestChanges / metrics.total : null;
  return metrics;
}

export function collectMetrics(store: Store, sprint: number): SprintMetrics {
  const runSprints = new Map<string, number>();
  const runs: SprintMetrics["runs"] = { count: 0, tokens: 0, costUsd: 0, usageMissing: 0 };
  for (const runId of store.listRunIds()) {
    try {
      const run = store.readRunState(runId);
      runSprints.set(run.id, run.sprint);
      if (run.sprint !== sprint) continue;
      runs.count += 1;
      if (run.usage.usageMissing) runs.usageMissing += 1;
      if (typeof run.usage.tokens === "number") runs.tokens += run.usage.tokens;
      if (typeof run.usage.costUsd === "number") runs.costUsd += run.usage.costUsd;
    } catch {
      // Broken run files are ignored by metrics, like the read-only history.
    }
  }
  const reviews = emptyReviewMetrics();
  const byTask: Record<string, ReviewMetrics> = {};
  if (existsSync(store.eventsPath)) {
    for (const line of readFileSync(store.eventsPath, "utf8").split(/\r?\n/)) {
      if (line.trim() === "") continue;
      let event: RawEvent;
      try {
        const parsed = JSON.parse(line) as unknown;
        if (!isRecord(parsed)) continue;
        event = parsed as RawEvent;
      } catch {
        continue;
      }
      if (event.type !== "review_verdict") continue;
      if (typeof event.run !== "string" || runSprints.get(event.run) !== sprint) continue;
      addReview(reviews, event);
      const taskKey = typeof event.task === "string" && event.task !== "" ? event.task : "unknown";
      byTask[taskKey] ??= emptyReviewMetrics();
      addReview(byTask[taskKey], event);
    }
  }
  finalize(reviews);
  for (const taskMetrics of Object.values(byTask)) finalize(taskMetrics);
  const reviewCostShare = runs.costUsd > 0 ? reviews.usage.costUsd / runs.costUsd : null;
  const reviewTokenShare = runs.tokens > 0 ? reviews.usage.tokens / runs.tokens : null;
  return {
    sprint,
    runs,
    reviews: { ...reviews, reviewCostShare, reviewTokenShare },
    byTask,
  };
}

export function formatMetrics(metrics: SprintMetrics): string {
  const pct = (value: number | null): string => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);
  const reviews = metrics.reviews;
  const lines = [
    `crew-loop metrics — sprint ${String(metrics.sprint).padStart(2, "0")}`,
    `runs: ${metrics.runs.count}; tokens=${metrics.runs.tokens}; cost=$${metrics.runs.costUsd.toFixed(4)}; usage_missing=${metrics.runs.usageMissing}`,
    `reviews: ${reviews.total}; REQUEST_CHANGES=${reviews.requestChanges} (${pct(reviews.requestChangesShare)}); APPROVE=${reviews.approved}`,
    `roles: reviewer=${reviews.byRole.reviewer}; security=${reviews.byRole.security}; other=${reviews.byRole.other}`,
    `scope: full=${reviews.byScope.full}; delta=${reviews.byScope.delta}; unknown=${reviews.byScope.unknown}`,
    `blocking: P0=${reviews.blocking.P0}; P1=${reviews.blocking.P1}; P2=${reviews.blocking.P2}; P3=${reviews.blocking.P3}; total=${reviews.blocking.total}`,
    `review usage: tokens=${reviews.usage.tokens}; cost=$${reviews.usage.costUsd.toFixed(4)}; missing=${reviews.usage.missing}`,
    `share: cost=${pct(reviews.reviewCostShare)}; tokens=${pct(reviews.reviewTokenShare)}; duration_ms=${reviews.durationMs}`,
  ];
  for (const [task, taskMetrics] of Object.entries(metrics.byTask).sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(
      `task ${task}: reviews=${taskMetrics.total}; REQUEST_CHANGES=${taskMetrics.requestChanges}; ` +
        `P0=${taskMetrics.blocking.P0}; P1=${taskMetrics.blocking.P1}; P2=${taskMetrics.blocking.P2}; P3=${taskMetrics.blocking.P3}; ` +
        `tokens=${taskMetrics.usage.tokens}; cost=$${taskMetrics.usage.costUsd.toFixed(4)}; duration_ms=${taskMetrics.durationMs}`,
    );
  }
  return lines.join("\n");
}

export function metricsPath(store: Store): string {
  return toPosix(store.eventsPath);
}
