import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultConfig } from "../src/config.ts";
import { newRunState } from "../src/loop-support.ts";
import { collectMetrics } from "../src/metrics.ts";
import { Store } from "../src/store.ts";
import { copyFixture, readJson, runCli } from "./helpers/fixture.ts";

const HEAD1 = "1".repeat(40);
const HEAD2 = "2".repeat(40);

function seed(project: string): void {
  const config = defaultConfig();
  const run = newRunState("run-20261220100000-aaaaaa", 1, config, null);
  run.status = "finished";
  run.usage.tokens = 200;
  run.usage.costUsd = 0.025;
  run.usage.byRole = {
    worker: { tokens: 50, costUsd: 0.005 },
    reviewer: { tokens: 130, costUsd: 0.018 },
    security: { tokens: 20, costUsd: 0.002 },
  };
  const store = new Store(project);
  store.writeRunState(run);
  const events = [
    { ts: "2026-12-20T10:00:00.000Z", run: run.id, task: "01.1", type: "review_started", actor: "runtime", data: { round: 1, scope: "full", head: HEAD1 } },
    {
      ts: "2026-12-20T10:00:01.000Z", run: run.id, task: "01.1", type: "review_verdict", actor: "runtime",
      data: { verdict: "REQUEST_CHANGES", round: 1, role: "reviewer", scope: "full", head: HEAD1, previousHead: null, deltaLines: null, blocking: 1, severity: { P0: 0, P1: 0, P2: 1, P3: 0 }, durationMs: 1000, usage: { tokens: 100, costUsd: 0.01 } },
    },
    {
      ts: "2026-12-20T10:00:02.000Z", run: run.id, task: "01.1", type: "review_verdict", actor: "runtime",
      data: { verdict: "APPROVE", round: 1, role: "security", security: true, scope: "full", head: HEAD1, previousHead: null, deltaLines: null, blocking: 0, severity: { P0: 0, P1: 0, P2: 0, P3: 0 }, durationMs: 500, usage: { tokens: 20, costUsd: 0.002 } },
    },
    {
      ts: "2026-12-20T10:00:03.000Z", run: run.id, task: "01.1", type: "review_verdict", actor: "runtime",
      data: { verdict: "APPROVE", round: 2, role: "reviewer", scope: "delta", head: HEAD2, previousHead: HEAD1, deltaLines: 10, blocking: 0, severity: { P0: 0, P1: 0, P2: 0, P3: 0 }, durationMs: 700, usage: { tokens: 30, costUsd: 0.008 } },
    },
  ];
  writeFileSync(join(project, ".scrum/events.jsonl"), `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
}

test("metrics aggregate review verdicts, severity, scope, duration, usage and task breakdown", () => {
  const project = copyFixture((dir) => seed(dir));
  const metrics = collectMetrics(new Store(project), 1);
  assert.equal(metrics.runs.count, 1);
  assert.equal(metrics.runs.tokens, 200);
  assert.equal(metrics.reviews.total, 3);
  assert.equal(metrics.reviews.requestChanges, 1);
  assert.equal(metrics.reviews.requestChangesShare, 1 / 3);
  assert.deepEqual(metrics.reviews.byRole, { reviewer: 2, security: 1, other: 0 });
  assert.deepEqual(metrics.reviews.byScope, { full: 2, delta: 1, unknown: 0 });
  assert.equal(metrics.reviews.blocking.P2, 1);
  assert.equal(metrics.reviews.blocking.total, 1);
  assert.equal(metrics.reviews.durationMs, 2200);
  assert.equal(metrics.reviews.usage.tokens, 150);
  assert.equal(metrics.reviews.usage.missing, 0);
  assert.equal(metrics.reviews.reviewCostShare, 0.02 / 0.025);
  assert.equal(metrics.byTask["01.1"]?.total, 3);
});

test("metrics CLI supports --json and keeps reading legacy review verdicts", () => {
  const project = copyFixture((dir) => {
    seed(dir);
    const store = new Store(dir);
    const run = readJson<{ id: string }>(dir, ".scrum/runs/run-20261220100000-aaaaaa/run.json");
    const legacy = { ts: "2026-12-20T10:00:04.000Z", run: run.id, task: "01.1", type: "review_verdict", actor: "runtime", data: { verdict: "APPROVE", round: 1, blocking: 0 } };
    const current = readFileSync(join(dir, ".scrum/events.jsonl"), "utf8");
    writeFileSync(store.eventsPath, `${current}${JSON.stringify(legacy)}\n`);
  });
  const result = runCli(project, ["metrics", "--sprint", "1", "--json"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const parsed = JSON.parse(result.stdout) as {
    reviews: { total: number; byScope: { unknown: number }; severityKnown: number; usage: { missing: number } };
  };
  assert.equal(parsed.reviews.total, 4);
  assert.equal(parsed.reviews.byScope.unknown, 1);
  assert.equal(parsed.reviews.severityKnown, 3);
  assert.equal(parsed.reviews.usage.missing, 1);
  const text = runCli(project, ["metrics", "--sprint", "1"]);
  assert.equal(text.status, 0, text.stderr + text.stdout);
  assert.match(text.stdout, /crew-loop metrics — sprint 01/);
});
