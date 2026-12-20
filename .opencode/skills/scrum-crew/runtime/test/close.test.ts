import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { copyFixture, editFile, runCli } from "./helpers/fixture.ts";

function writeFile(dir: string, path: string, content: string): void {
  const full = join(dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function completedFixture(options: { change?: string; tasksMd?: string } = {}): string {
  return copyFixture((dir) => {
    const change = options.change ?? "No spec change: fixture";
    editFile(dir, ".scrum/sprints/01/tasks/01.1/brief.md", (content) =>
      content.replace('change: "No spec change: fixture"', `change: "${change}"`),
    );
    editFile(dir, ".scrum/board.json", (content) => {
      const board = JSON.parse(content) as { tasks: Array<Record<string, unknown>> };
      if (board.tasks[0]) {
        board.tasks[0].status = "done";
        board.tasks[0].owner = "backend";
        board.tasks[0].pr = null;
      }
      return `${JSON.stringify(board, null, 2)}\n`;
    });
    editFile(dir, ".scrum/README.md", (content) =>
      content.replace(/"phase":"BUILDING"/, '"phase":"BUILDING"'),
    );
    editFile(dir, ".scrum/sprints/01/sprint.md", (content) =>
      content.replace("| 01.1 | [brief](tasks/01.1/brief.md) | No spec change: fixture | — | — | — | ready |", `| 01.1 | [brief](tasks/01.1/brief.md) | ${change} | — | — | — | done |`),
    );
    writeFile(
      dir,
      ".scrum/events.jsonl",
      `${JSON.stringify({
        ts: "2026-12-20T10:00:00.000Z",
        run: "run-1",
        task: "01.1",
        type: "task_done",
        actor: "runtime",
        data: { commit: "abc", pr: null },
      })}\n`,
    );
    writeFile(dir, ".scrum/sprints/01/tasks/01.1/report.md", "# Report\n\nDone.\n");
    writeFile(dir, ".scrum/sprints/01/tasks/01.1/handoff.md", "# Handoff\n\nDone.\n");
    writeFile(dir, ".scrum/sprints/01/tasks/01.1/evidence/verify-1.txt", "ok\n");
    writeFile(
      dir,
      ".scrum/reviews/01-01.1-r1.md",
      "---\ntask: \"01.1\"\nverdict: APPROVE\npr: null\nround: 1\nreviewer: \"scrum-reviewer\"\nblocking: []\n---\n\n# Review\n\nApproved.\n",
    );
    if (change !== "No spec change: fixture") {
      writeFile(
        dir,
        `openspec/changes/${change}/tasks.md`,
        options.tasksMd ?? "- [x] D1 Done.\n",
      );
    }
  });
}

test("close validator passes for a completed sprint and prints canonical trace", () => {
  const project = completedFixture();
  const result = runCli(project, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /close check: OK/);
  assert.match(result.stdout, /\| 01\.1 \| \[brief\]\(tasks\/01\.1\/brief\.md\)/);
  assert.match(result.stdout, /\| done \|/);
  assert.match(result.stdout, /\[r1\]\(\.\.\/\.\.\/reviews\/01-01\.1-r1\.md\)/);
  assert.match(result.stdout, /no files were changed/);
});

test("close validator reports non-done tasks and stale trace", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/sprints/01/sprint.md", (content) => content.replace("| ready |", "| in_review |"));
  });
  const result = runCli(project, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(result.status, 3, result.stderr + result.stdout);
  assert.match(result.stderr, /task 01\.1 is ready, expected done/);
  assert.match(result.stderr, /trace/);
});

test("close validator reports missing or duplicate task_done events", () => {
  const missingProject = completedFixture();
  writeFileSync(join(missingProject, ".scrum/events.jsonl"), "");
  const missing = runCli(missingProject, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(missing.status, 3, missing.stderr + missing.stdout);
  assert.match(missing.stderr, /missing task_done events: 01\.1/);
  assert.match(missing.stderr, /task_done events count 0 != board done 1/);

  const duplicateProject = completedFixture();
  const line = '{"ts":"2026-12-20T10:00:00.000Z","run":"run-1","task":"01.1","type":"task_done","actor":"runtime","data":{}}\n';
  writeFileSync(join(duplicateProject, ".scrum/events.jsonl"), line + line);
  const duplicate = runCli(duplicateProject, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(duplicate.status, 3, duplicate.stderr + duplicate.stdout);
  assert.match(duplicate.stderr, /duplicate task_done events: 01\.1/);
});

test("close validator blocks unchecked tasks without a registered residual PBI", () => {
  const change = "01-test-change";
  const blocked = completedFixture({ change, tasksMd: "- [ ] D4. Partial feature without owner.\n" });
  const failed = runCli(blocked, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(failed.status, 3, failed.stderr + failed.stdout);
  assert.match(failed.stderr, /unchecked item/);
  assert.match(failed.stderr, /PBI residual/);
  assert.match(failed.stderr, /tasks\.md/);
  const fixed = completedFixture({
    change,
    tasksMd: "- [ ] D4. Partial feature.\n  Residual: PBI-TEST-1 (owner Backend, срок 31.12.2026).\n",
  });
  writeFile(
    fixed,
    "docs/tasks/backlog.md",
    "# Backlog\n\n- [ ] PBI-TEST-1. Partial feature.\n  Owner: Backend; срок: 31.12.2026.\n",
  );
  const passed = runCli(fixed, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(passed.status, 0, passed.stderr + passed.stdout);
  assert.match(passed.stdout, /close check: OK/);
});

test("close validator reports broken links in sprint map and sprint file", () => {
  const project = completedFixture();
  writeFileSync(join(project, ".scrum/sprints/01/sprint.md"), "# Sprint 01\n\n[broken](missing.md)\n");
  const result = runCli(project, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(result.status, 3, result.stderr + result.stdout);
  assert.match(result.stderr, /broken link: missing\.md/);
});
