import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import type { RunState } from "../src/types.ts";
import { buildRun, testConfig } from "./helpers/store.ts";

function setup(): { root: string; store: Store } {
  const root = mkdtempSync(join(tmpdir(), "crew-loop-store-"));
  const store = new Store(root);
  mkdirSync(join(root, ".scrum"), { recursive: true });
  store.initControlFiles();
  return { root, store };
}

test("initControlFiles does not overwrite existing files", () => {
  const { store } = setup();
  const state = store.readState();
  state.notes = "changed";
  store.writeState(state);
  const created = store.initControlFiles();
  assert.deepEqual(created, []);
  assert.equal(store.readState().notes, "changed");
  const fresh = new Store(mkdtempSync(join(tmpdir(), "crew-loop-store-")));
  const freshCreated = fresh.initControlFiles();
  assert.ok(freshCreated.includes(".scrum/state.json"));
  assert.ok(freshCreated.includes(".scrum/board.json"));
});

test("board updates and map freshness validation", () => {
  const { store } = setup();
  const board = store.readBoard();
  board.tasks.push({
    id: "01.1",
    title: "Task",
    status: "ready",
    sprint: 1,
    brief: "sprints/01/tasks/01.1/brief.md",
  });
  store.writeBoard(board);
  let state = store.readState();
  state.phase = "BUILDING";
  state.sprint = 1;
  store.writeState(state);
  mkdirSync(join(store.scrumDir, "sprints/01/tasks/01.1"), { recursive: true });
  writeFileSync(join(store.scrumDir, "sprints/01/tasks/01.1/brief.md"), "brief\n");
  writeFileSync(store.sprintFile(1), "sprint\n");
  writeFileSync(join(store.root, "AGENTS.md"), "agents\n");
  store.updateMap(state, board);
  assert.deepEqual(store.validateMap(state, board), []);
  store.updateBoardTask(board, "01.1", { status: "in_progress" });
  assert.ok(store.validateMap(state, board).some((e) => e.includes("active tasks")));
  store.updateMap(state, board);
  assert.deepEqual(store.validateMap(state, board), []);
  state.phase = "REVIEW";
  assert.ok(store.validateMap(state, board).some((e) => e.includes("phase")));
});

test("map validation accepts the legacy bullet format and reports broken links", () => {
  const { store } = setup();
  const state = store.readState();
  const board = store.readBoard();
  writeFileSync(
    store.mapPath,
    "# Карта\n\n- Phase: INIT\n- Sprint: —\n- Active tasks: —\n\n[state](state.json) [missing](missing.md)\n",
  );
  const errors = store.validateMap(state, board);
  assert.ok(errors.some((e) => e.includes("broken link: missing.md")));
  writeFileSync(store.mapPath, "# Карта\n\n- Phase: INIT\n- Sprint: —\n- Active tasks: —\n");
  assert.deepEqual(store.validateMap(state, board), []);
  writeFileSync(store.mapPath, "# Карта\n\n- Phase: BUILDING\n- Sprint: 01\n- Active tasks: —\n");
  assert.ok(store.validateMap(state, board).some((e) => e.includes("phase")));
});

test("events append repairs a partial trailing line and validates", () => {
  const { store } = setup();
  store.appendEvent({ run: "r1", task: null, type: "run_started", data: {} });
  writeFileSync(store.eventsPath, `${readFileSync(store.eventsPath, "utf8")}{"ts":"partial`);
  store.appendEvent({ run: "r1", task: "01.1", type: "task_picked", data: {} });
  const lines = readFileSync(store.eventsPath, "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  const parsed = lines.map((line) => JSON.parse(line) as { type: string; actor: string });
  assert.equal(parsed[1]?.type, "task_picked");
  assert.equal(parsed[1]?.actor, "runtime");
});

test("run lock acquires, rejects live owners, removes stale locks and releases", () => {
  const { store } = setup();
  store.acquireRunLock("run-a");
  assert.equal(store.isLockLive(), true);
  assert.equal(store.readLockRunId(), "run-a");
  assert.throws(() => store.acquireRunLock("run-b"), /another crew-loop process/);
  store.heartbeatLock("run-a");
  store.releaseLock("run-a");
  assert.equal(existsSync(store.lockPath), false);
  mkdirSync(join(store.scrumDir, "locks"), { recursive: true });
  writeFileSync(
    store.lockPath,
    JSON.stringify({
      runId: "dead",
      pid: 999999,
      hostname: hostname(),
      startedAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    }),
  );
  store.acquireRunLock("run-c");
  assert.equal(store.readLockRunId(), "run-c");
  store.releaseLock("run-c");
});

test("checkpoints copy task artifacts and budget mirrors run usage", () => {
  const { root, store } = setup();
  const taskDir = join(root, "worktree-task");
  mkdirSync(join(taskDir, "evidence"), { recursive: true });
  writeFileSync(join(taskDir, "brief.md"), "brief\n");
  writeFileSync(join(taskDir, "report.md"), "report\n");
  writeFileSync(join(taskDir, "handoff.md"), "handoff\n");
  writeFileSync(join(taskDir, "evidence/verify.txt"), "ok\n");
  store.checkpointTask("run-1", "01.1", taskDir);
  const checkpoint = store.runCheckpointDir("run-1", "01.1");
  assert.equal(readFileSync(join(checkpoint, "report.md"), "utf8"), "report\n");
  assert.equal(readFileSync(join(checkpoint, "evidence/verify.txt"), "utf8"), "ok\n");
  const run: RunState = buildRun("run-1");
  run.usage.tokens = 20;
  run.usage.costUsd = 0.02;
  run.usage.byTask["01.1"] = { tokens: 20, costUsd: 0.02 };
  store.writeBudgetFromRun(run, testConfig());
  const budget = store.readBudget();
  assert.equal(budget.spent_tokens, 20);
  assert.equal(budget.spent_usd, 0.02);
  assert.equal(budget.run, "run-1");
  assert.equal(budget.policy.finish_only_at, 0.9);
});

test("control files validation reports corrupt JSON and schema errors", () => {
  const { store } = setup();
  assert.deepEqual(store.validateControlFiles(), []);
  writeFileSync(store.statePath, "{bad");
  assert.ok(store.validateControlFiles().some((e) => e.startsWith("state.json")));
  writeFileSync(store.boardPath, JSON.stringify({ schema: 2 }));
  assert.ok(store.validateControlFiles().some((e) => e.startsWith("board.json")));
  writeFileSync(store.budgetPath, JSON.stringify({ schema: 1 }));
  assert.ok(store.validateControlFiles().some((e) => e.startsWith("budget.json")));
  writeFileSync(store.eventsPath, "bad\n");
  assert.ok(store.validateControlFiles().some((e) => e.startsWith("events.jsonl")));
});

test("resolveBoardBrief supports .scrum-relative and root-relative paths", () => {
  const { root, store } = setup();
  const a = store.resolveBoardBrief({
    id: "x",
    title: "x",
    status: "ready",
    sprint: 1,
    brief: "sprints/01/tasks/x/brief.md",
  });
  assert.equal(a, join(root, ".scrum/sprints/01/tasks/x/brief.md"));
  const b = store.resolveBoardBrief({
    id: "x",
    title: "x",
    status: "ready",
    sprint: 1,
    brief: ".scrum/sprints/01/tasks/x/brief.md",
  });
  assert.equal(b, a);
});


