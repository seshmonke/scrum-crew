import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { defaultConfig, validateConfig } from "../src/config.ts";
import { parseBrief, validateBoardValue, validateRunValue } from "../src/schemas.ts";
import { Store } from "../src/store.ts";
import { copyFixture, runCli } from "./helpers/fixture.ts";
import { buildRun } from "./helpers/store.ts";

function boardWith(id: string, brief = "sprints/01/tasks/01.1/brief.md") {
  return {
    schema: 1,
    updated_at: "2026-12-20T00:00:00Z",
    tasks: [{ id, title: "Task", status: "ready", sprint: 1, brief }],
  };
}

function briefWith(task: string): string {
  return [
    "---",
    `task: "${task}"`,
    "sprint: 1",
    'slug: "answer"',
    "tier: T1",
    'change: "No spec change: test"',
    "owns:",
    '  - "src/"',
    "human_gates: []",
    "---",
    "",
    "# Brief",
    "",
  ].join("\n");
}

test("board schema rejects path-like task identifiers and brief paths", () => {
  assert.deepEqual(validateBoardValue(boardWith("01.1")), []);
  for (const id of ["../evil", "a/b", "a\\b", "..", "", "a..b"]) {
    assert.ok(
      validateBoardValue(boardWith(id)).some((error) => error.includes("id")),
      `task id must be rejected: ${JSON.stringify(id)}`,
    );
  }
  for (const brief of ["../../outside.md", "/etc/passwd", "sprints/../../outside.md", "a\\b.md"]) {
    assert.ok(
      validateBoardValue(boardWith("01.1", brief)).some((error) => error.includes("brief")),
      `brief path must be rejected: ${JSON.stringify(brief)}`,
    );
  }
});

test("brief parser rejects path-like task identifiers", () => {
  assert.equal(parseBrief(briefWith("01.1")).task, "01.1");
  for (const id of ["../evil", "a/b", "a\\b", "..", "a..b"]) {
    assert.throws(() => parseBrief(briefWith(id)), /task must be a safe identifier/);
  }
});

test("Store methods reject unsafe identifiers and brief escapes", () => {
  const root = mkdtempSync(join(tmpdir(), "crew-loop-paths-"));
  mkdirSync(join(root, ".scrum"), { recursive: true });
  const store = new Store(root);
  for (const id of ["../evil", "a/b", "a\\b", "..", ""]) {
    assert.throws(() => store.runDir(id), /safe identifier/);
    assert.throws(() => store.runStatePath(id), /safe identifier/);
    assert.throws(() => store.taskDir(1, id), /safe identifier/);
    assert.throws(() => store.approvalPath(id), /safe identifier/);
    assert.throws(() => store.reviewPath(1, id, 1), /safe identifier/);
    assert.throws(() => store.questionPath(id), /safe identifier/);
  }
  assert.throws(
    () => store.resolveBoardBrief({ id: "01.1", title: "x", status: "ready", sprint: 1, brief: "../../outside.md" }),
    /escapes|outside/i,
  );
  assert.throws(
    () => store.resolveBoardBrief({ id: "01.1", title: "x", status: "ready", sprint: 1, brief: ".scrum/../outside.md" }),
    /outside|escapes|brief/i,
  );
  const valid = store.resolveBoardBrief({
    id: "01.1",
    title: "x",
    status: "ready",
    sprint: 1,
    brief: "sprints/01/tasks/01.1/brief.md",
  });
  assert.equal(relative(store.scrumDir, valid).startsWith(".."), false);
});

test("config rejects worktreeDir that points at the repo root or outside it", () => {
  const config = defaultConfig();
  config.git.worktreeDir = ".worktrees";
  assert.deepEqual(validateConfig(config, { requireVerify: false }), []);
  for (const worktreeDir of [".", "./", "../outside", "/outside/repo", "a/../b", "a/./b", "a\\b", ".git/hooks"]) {
    const candidate = defaultConfig();
    candidate.git.worktreeDir = worktreeDir;
    assert.ok(
      validateConfig(candidate, { requireVerify: false }).some((error) => error.includes("worktreeDir")),
      `worktreeDir must be rejected: ${JSON.stringify(worktreeDir)}`,
    );
  }
});

test("run state schema and Store.readRunState reject malformed or escaping state", () => {
  const root = mkdtempSync(join(tmpdir(), "crew-loop-run-state-"));
  mkdirSync(join(root, ".scrum", "runs", "run-1"), { recursive: true });
  writeFileSync(
    join(root, ".scrum", "runs", "run-1", "run.json"),
    `${JSON.stringify(buildRun("run-1"), null, 2)}\n`,
  );
  const store = new Store(root);
  assert.equal(store.readRunState("run-1").id, "run-1");
  assert.throws(() => store.readRunState("../../escape"), /safe identifier/);

  const valid = buildRun("run-1");
  assert.deepEqual(validateRunValue(valid), []);
  assert.ok(validateRunValue({ ...valid, id: "../evil" }).some((error) => error.includes("id")));
  assert.ok(validateRunValue({ ...valid, status: "weird" }).some((error) => error.includes("status")));
  assert.ok(validateRunValue({ ...valid, taskId: "../evil" }).some((error) => error.includes("taskId")));
  assert.ok(validateRunValue({ ...valid, usage: null }).some((error) => error.includes("usage")));

  writeFileSync(
    join(root, ".scrum", "runs", "run-1", "run.json"),
    `${JSON.stringify({ ...valid, id: "other-run" }, null, 2)}\n`,
  );
  assert.throws(() => store.readRunState("run-1"), /does not match/);

  writeFileSync(
    join(root, ".scrum", "runs", "run-1", "run.json"),
    `${JSON.stringify({ ...valid, worktree: join(root, "..", "outside") }, null, 2)}\n`,
  );
  assert.throws(() => store.readRunState("run-1"), /worktree/);
});

test("resume rejects a run id that escapes the runs directory", () => {
  const project = copyFixture();
  const outsideDir = join(dirname(project), "escape");
  mkdirSync(outsideDir, { recursive: true });
  writeFileSync(
    join(outsideDir, "run.json"),
    `${JSON.stringify({ ...buildRun("escape"), status: "finished" }, null, 2)}\n`,
  );
  const result = runCli(project, ["resume", "../../../escape"]);
  assert.equal(result.status, 3, result.stderr + result.stdout);
  assert.match(result.stderr, /run id must be a safe identifier/);
});
