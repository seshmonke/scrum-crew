import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSnapshot } from "../src/ui-model.ts";
import { startUiServer } from "../src/ui-server.ts";

function planningProject(options: { withRun?: boolean; statuses?: string[] } = {}): string {
  const root = mkdtempSync(join(tmpdir(), "crew-loop-planning-"));
  const scrum = join(root, ".scrum");
  mkdirSync(join(scrum, "sprints", "01", "tasks", "01.1"), { recursive: true });
  mkdirSync(join(scrum, "sprints", "01", "tasks", "01.2"), { recursive: true });
  writeFileSync(
    join(scrum, "state.json"),
    JSON.stringify({
      schema: 1,
      phase: "PLANNING",
      sprint: 1,
      cycle: 0,
      updated_at: "2026-12-20T10:00:00.000Z",
      stop: false,
      human_gate: null,
      notes: "",
      active_run: null,
      last_run: options.withRun ? "run-1" : null,
    }),
  );
  const statuses = options.statuses ?? ["ready", "in_progress"];
  writeFileSync(
    join(scrum, "board.json"),
    JSON.stringify({
      schema: 1,
      updated_at: "2026-12-20T10:00:00.000Z",
      tasks: statuses.map((status, index) => ({
        id: `01.${index + 1}`,
        title: index === 0 ? "Add answer module" : "Wire screen",
        status,
        sprint: 1,
        owner: index === 0 ? "backend" : "frontend",
        brief: `sprints/01/tasks/01.${index + 1}/brief.md`,
        depends_on: index === 1 ? ["01.1"] : [],
        pr: null,
      })),
    }),
  );
  for (const id of ["01.1", "01.2"]) {
    writeFileSync(
      join(scrum, "sprints", "01", "tasks", id, "brief.md"),
      `---\ntask: "${id}"\nsprint: 1\nslug: "task-${id.replace(".", "-")}"\ntier: T1\nchange: "No spec change: test"\nrole: "backend"\nowns:\n  - "src/"\nhuman_gates: []\n---\n\n# Brief ${id}\n`,
    );
  }
  if (options.withRun) {
    mkdirSync(join(scrum, "runs", "run-1"), { recursive: true });
    writeFileSync(
      join(scrum, "runs", "run-1", "run.json"),
      JSON.stringify({
        schema: 1,
        id: "run-1",
        sprint: 1,
        status: "finished",
        createdAt: "2026-12-20T09:00:00.000Z",
        updatedAt: "2026-12-20T09:10:00.000Z",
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
        usage: { tokens: null, costUsd: null, taskTokens: null, taskCostUsd: null, byTask: {}, usageMissing: false },
        processedTasks: ["01.1"],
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
      }),
    );
  }
  return root;
}

test("snapshot without run shows planning tasks, statuses, briefs and next step", () => {
  const root = planningProject();
  const snapshot = buildSnapshot(root, { now: new Date("2026-12-20T10:00:00.000Z") });
  assert.equal(snapshot.mode, "empty");
  assert.equal(snapshot.run, null);
  assert.ok(snapshot.planning);
  assert.equal(snapshot.planning.sprint, 1);
  assert.equal(snapshot.planning.counts.ready, 1);
  assert.equal(snapshot.planning.counts.in_progress, 1);
  assert.equal(snapshot.planning.tasks.length, 2);
  assert.equal(snapshot.planning.tasks[0]?.id, "01.1");
  assert.equal(snapshot.planning.tasks[0]?.role, "backend");
  assert.equal(snapshot.planning.tasks[0]?.brief, "sprints/01/tasks/01.1/brief.md");
  assert.deepEqual(snapshot.planning.tasks[1]?.dependsOn, ["01.1"]);
  assert.match(snapshot.planning.nextStep, /crew-loop run --sprint 1/);
  assert.equal(JSON.stringify(snapshot).includes(root), false);
});

test("snapshot with an active or last run keeps planning off", () => {
  const snapshot = buildSnapshot(planningProject({ withRun: true }), { now: new Date("2026-12-20T10:00:00.000Z") });
  assert.equal(snapshot.mode, "last");
  assert.ok(snapshot.run);
  assert.equal(snapshot.planning, null);
});

test("ui server serves planning briefs read-only and rejects invalid paths", async () => {
  const root = planningProject();
  const phone = ["+7", "999", "000", "00", "01"].join("");
  const briefPath = join(root, ".scrum/sprints/01/tasks/01.1/brief.md");
  writeFileSync(briefPath, `${readFileSync(briefPath, "utf8")}\nphone ${phone}\n`);
  const server = await startUiServer({ root, port: 0 });
  try {
    const brief = await fetch(`${server.url}api/brief?sprint=1&task=01.1`);
    assert.equal(brief.status, 200);
    const briefText = await brief.text();
    assert.match(briefText, /# Brief 01\.1/);
    assert.equal(briefText.includes(phone), false);
    assert.match(briefText, /<phone>/);
    assert.equal(brief.headers.get("cache-control"), "no-store");
    for (const query of ["sprint=1&task=../state", "sprint=0&task=01.1", "sprint=1&task=missing", "sprint=abc&task=01.1"]) {
      const bad = await fetch(`${server.url}api/brief?${query}`);
      assert.ok([400, 404].includes(bad.status), `${query} -> ${bad.status}`);
    }
    const snapshotResponse = await fetch(`${server.url}api/snapshot`);
    const snapshot = (await snapshotResponse.json()) as { planning: { tasks: unknown[] } | null };
    assert.equal(snapshot.planning?.tasks.length, 2);
  } finally {
    await server.close();
  }
});

test("ui brief route rejects unsafe ids without crashing the server", async () => {
  const root = planningProject();
  const server = await startUiServer({ root, port: 0 });
  try {
    for (const taskId of ["a..b", "a".repeat(129)]) {
      const bad = await fetch(`${server.url}api/brief?sprint=1&task=${encodeURIComponent(taskId)}`);
      assert.equal(bad.status, 400);
    }
    const alive = await fetch(`${server.url}api/snapshot`);
    assert.equal(alive.status, 200);
  } finally {
    await server.close();
  }
});
