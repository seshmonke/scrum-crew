import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { startUiServer } from "../src/ui-server.ts";
import type { UiSnapshot } from "../src/ui-model.ts";
import { copyFixture, readJson, readScenario, spawnCli, waitFor, writeScenario } from "./helpers/fixture.ts";

function tree(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir).sort()) {
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        out.push(`d ${full}`);
        visit(full);
      } else {
        out.push(`f ${full} ${readFileSync(full, "utf8")}`);
      }
    }
  };
  visit(root);
  return out;
}

async function fetchSnapshot(url: string): Promise<UiSnapshot> {
  const response = await fetch(`${url}api/snapshot`, { cache: "no-store" });
  assert.equal(response.status, 200);
  return (await response.json()) as UiSnapshot;
}

test("ui snapshot follows a live fixture run without writing to .scrum", async () => {
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    const worker = scenario.steps["worker:1"] ?? {};
    worker.sleepMs = 2500;
    scenario.steps["worker:1"] = worker;
    writeScenario(dir, scenario);
  });
  const run = spawnCli(project, ["run", "--sprint", "1"]);
  let server: Awaited<ReturnType<typeof startUiServer>> | null = null;
  try {
    await waitFor(() => {
      try {
        const state = readJson<{ active_run?: string | null }>(project, ".scrum/state.json");
        if (!state.active_run) return false;
        const current = readJson<{ status?: string; phase?: string; currentStep?: { key?: string } }>(
          project,
          `.scrum/runs/${state.active_run}/run.json`,
        );
        return current.status === "running" && current.phase === "WORKING" && current.currentStep?.key === "worker:1";
      } catch {
        return false;
      }
    });

    server = await startUiServer({ root: project, port: 0 });
    const before = tree(join(project, ".scrum"));
    const live = await fetchSnapshot(server.url);
    assert.equal(live.mode, "live");
    assert.equal(live.run?.active, true);
    assert.equal(live.run?.taskId, "01.1");
    assert.equal(live.stage.flowStep, "worker");
    assert.equal(live.roles.worker.status, "working");
    assert.equal(live.roles.worker.bubble, "пишет код");
    assert.equal(live.activity.available, false);
    assert.equal(JSON.stringify(live).includes(project), false);
    await fetchSnapshot(server.url);
    assert.deepEqual(tree(join(project, ".scrum")), before, "ui requests must not change .scrum");

    const done = await run.done;
    assert.equal(done.status, 0, done.stderr + done.stdout);
    const last = await fetchSnapshot(server.url);
    assert.equal(last.mode, "last");
    assert.equal(last.run?.status, "finished");
    assert.equal(last.run?.active, false);
    assert.equal(last.stage.flowStep, "done");
    assert.equal(last.roles.runtime.status, "done");
    assert.ok(last.events.some((event) => event.type === "task_done"));
    assert.ok(last.events.some((event) => event.type === "run_finished"));

    const runId = last.run?.id;
    assert.ok(runId);
    const historyRes = await fetch(`${server.url}api/history`, { cache: "no-store" });
    assert.equal(historyRes.status, 200);
    const history = (await historyRes.json()) as { version: number; runs: { id: string; status: string }[] };
    assert.equal(history.version, 1);
    assert.equal(history.runs.some((item) => item.id === runId && item.status === "finished"), true);
    const timelineRes = await fetch(`${server.url}api/history?run=${encodeURIComponent(runId)}`, { cache: "no-store" });
    assert.equal(timelineRes.status, 200);
    const timeline = (await timelineRes.json()) as {
      run: { id: string; status: string };
      events: { type: string }[];
    };
    assert.equal(timeline.run.id, runId);
    assert.equal(timeline.run.status, "finished");
    assert.ok(timeline.events.some((event) => event.type === "task_done"));
    assert.ok(timeline.events.some((event) => event.type === "run_finished"));
    assert.equal(JSON.stringify(timeline).includes(project), false);
  } finally {
    if (server) await server.close();
    if (run.child.exitCode === null) run.child.kill("SIGTERM");
  }
});
