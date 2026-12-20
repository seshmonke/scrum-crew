import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { copyFixture, editFile, runCli } from "./helpers/fixture.ts";

function writeFile(dir: string, path: string, content: string): void {
  const full = join(dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function completedFixture(options: { change?: string; tasksMd?: string; tier?: string } = {}): string {
  return copyFixture((dir) => {
    const change = options.change ?? "No spec change: fixture";
    editFile(dir, ".scrum/sprints/01/tasks/01.1/brief.md", (content) => {
      let next = content.replace('change: "No spec change: fixture"', `change: "${change}"`);
      if (options.tier) next = next.replace("tier: T1", `tier: ${options.tier}`);
      return next;
    });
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
    writeFile(
      dir,
      ".scrum/sprints/01/tasks/01.1/evidence/verify-1.txt",
      `# verify\n\ncommand: true\ncwd: .\nhead: ${"a".repeat(40)}\ntime: 2026-12-20T10:00:00.000Z\nexit: 0\ntimed_out: false\nstopped: false\nresult: PASS\n\n## output\n\nok\n`,
    );
    writeFile(
      dir,
      ".scrum/reviews/01-01.1-r1.md",
      "---\ntask: \"01.1\"\nverdict: APPROVE\npr: null\nround: 1\nreviewer: \"scrum-reviewer\"\nhead: \"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"\nblocking: []\n---\n\n# Review\n\nApproved.\n",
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

test("close validator requires an APPROVE review and T2 security approval", () => {
  const noReview = completedFixture();
  rmSync(join(noReview, ".scrum/reviews/01-01.1-r1.md"));
  const missing = runCli(noReview, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(missing.status, 3, missing.stderr + missing.stdout);
  assert.match(missing.stderr, /review artifact missing/);

  const rejected = completedFixture();
  writeFile(
    rejected,
    ".scrum/reviews/01-01.1-r1.md",
    "---\ntask: \"01.1\"\nverdict: REQUEST_CHANGES\npr: null\nround: 1\nreviewer: \"scrum-reviewer\"\nhead: \"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"\nblocking:\n  - severity: P2\n    file: src/answer.mjs:1\n    finding: \"Not fixed.\"\n---\n\n# Review\n",
  );
  const changesRequested = runCli(rejected, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(changesRequested.status, 3, changesRequested.stderr + changesRequested.stdout);
  assert.match(changesRequested.stderr, /REQUEST_CHANGES, expected APPROVE/);

  const t2 = completedFixture({ tier: "T2" });
  const missingSecurity = runCli(t2, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(missingSecurity.status, 3, missingSecurity.stderr + missingSecurity.stdout);
  assert.match(missingSecurity.stderr, /security review artifact missing/);
  writeFile(
    t2,
    ".scrum/reviews/01-01.1-security-r1.md",
    "---\ntask: \"01.1\"\nverdict: APPROVE\npr: null\nround: 1\nreviewer: \"scrum-security-reviewer\"\nhead: \"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"\nblocking: []\n---\n\n# Security review\n\nApproved.\n",
  );
  const passed = runCli(t2, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(passed.status, 0, passed.stderr + passed.stdout);
});

test("close validator reports missing README and unknown trace rows", () => {
  const missingReadme = completedFixture();
  rmSync(join(missingReadme, ".scrum/README.md"));
  const missing = runCli(missingReadme, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(missing.status, 3, missing.stderr + missing.stdout);
  assert.match(missing.stderr, /\.scrum\/README\.md not found/);

  const extraRow = completedFixture();
  editFile(extraRow, ".scrum/sprints/01/sprint.md", (content) =>
    `${content.trimEnd()}\n| 99.9 | [brief](tasks/99.9/brief.md) | — | — | — | — | done |\n`,
  );
  const extra = runCli(extraRow, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(extra.status, 3, extra.stderr + extra.stdout);
  assert.match(extra.stderr, /unknown task 99\.9/);
});

test("close validator reports broken links in sprint map and sprint file", () => {
  const project = completedFixture();
  writeFileSync(join(project, ".scrum/sprints/01/sprint.md"), "# Sprint 01\n\n[broken](missing.md)\n");
  const result = runCli(project, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(result.status, 3, result.stderr + result.stdout);
  assert.match(result.stderr, /broken link: missing\.md/);
});

test("close validator rejects mismatched review metadata, sprint and verify evidence", () => {
  const wrongTask = completedFixture();
  editFile(wrongTask, ".scrum/reviews/01-01.1-r1.md", (content) => content.replace('task: "01.1"', 'task: "99.9"'));
  const taskResult = runCli(wrongTask, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(taskResult.status, 3, taskResult.stderr + taskResult.stdout);
  assert.match(taskResult.stderr, /review.*task|task 99\.9/i);

  const wrongRound = completedFixture();
  editFile(wrongRound, ".scrum/reviews/01-01.1-r1.md", (content) => content.replace("round: 1", "round: 2"));
  const roundResult = runCli(wrongRound, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(roundResult.status, 3, roundResult.stderr + roundResult.stdout);
  assert.match(roundResult.stderr, /round/i);

  const wrongReviewer = completedFixture();
  editFile(wrongReviewer, ".scrum/reviews/01-01.1-r1.md", (content) =>
    content.replace('reviewer: "scrum-reviewer"', 'reviewer: "other-reviewer"'),
  );
  const reviewerResult = runCli(wrongReviewer, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(reviewerResult.status, 3, reviewerResult.stderr + reviewerResult.stdout);
  assert.match(reviewerResult.stderr, /reviewer/i);

  const wrongSprint = completedFixture();
  editFile(wrongSprint, ".scrum/state.json", (content) => {
    const state = JSON.parse(content) as { sprint: number };
    state.sprint = 2;
    return `${JSON.stringify(state, null, 2)}\n`;
  });
  const sprintResult = runCli(wrongSprint, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(sprintResult.status, 3, sprintResult.stderr + sprintResult.stdout);
  assert.match(sprintResult.stderr, /sprint/i);

  const badEvidence = completedFixture();
  writeFile(badEvidence, ".scrum/sprints/01/tasks/01.1/evidence/verify-1.txt", "ok\n");
  const evidenceResult = runCli(badEvidence, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(evidenceResult.status, 3, evidenceResult.stderr + evidenceResult.stdout);
  assert.match(evidenceResult.stderr, /verify|PASS|head/i);
});

test("close accepts legacy review without head with warning and rejects head mismatches", () => {
  const head = "a".repeat(40);
  const legacy = completedFixture();
  writeFile(
    legacy,
    ".scrum/reviews/01-01.1-r1.md",
    "---\ntask: \"01.1\"\nverdict: APPROVE\npr: null\nround: 1\nreviewer: \"scrum-reviewer\"\nblocking: []\n---\n\n# Review\n\nApproved.\n",
  );
  const legacyResult = runCli(legacy, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(legacyResult.status, 0, legacyResult.stderr + legacyResult.stdout);
  assert.match(legacyResult.stdout, /legacy.*review.*has no head/i);

  const eventWithHead = completedFixture();
  writeFileSync(
    join(eventWithHead, ".scrum/events.jsonl"),
    `${JSON.stringify({ ts: "2026-12-20T10:00:00.000Z", run: "run-1", task: "01.1", type: "task_done", actor: "runtime", data: { commit: "abc", pr: null } })}\n` +
      `${JSON.stringify({ ts: "2026-12-20T10:01:00.000Z", run: "run-1", task: "01.1", type: "review_verdict", actor: "runtime", data: { verdict: "APPROVE", round: 1, blocking: 0, head } })}\n`,
  );
  writeFile(
    eventWithHead,
    ".scrum/reviews/01-01.1-r1.md",
    "---\ntask: \"01.1\"\nverdict: APPROVE\npr: null\nround: 1\nreviewer: \"scrum-reviewer\"\nblocking: []\n---\n\n# Review\n\nApproved.\n",
  );
  const newMissingHead = runCli(eventWithHead, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(newMissingHead.status, 3, newMissingHead.stderr + newMissingHead.stdout);
  assert.match(newMissingHead.stderr, /no head.*review_verdict records a head/i);

  const wrongHead = completedFixture();
  editFile(wrongHead, ".scrum/reviews/01-01.1-r1.md", (content) =>
    content.replace(head, "b".repeat(40)),
  );
  const wrongHeadResult = runCli(wrongHead, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(wrongHeadResult.status, 3, wrongHeadResult.stderr + wrongHeadResult.stdout);
  assert.match(wrongHeadResult.stderr, /no matching passing verify evidence/i);

  const wrongEvent = completedFixture();
  writeFileSync(
    join(wrongEvent, ".scrum/events.jsonl"),
    `${JSON.stringify({ ts: "2026-12-20T10:00:00.000Z", run: "run-1", task: "01.1", type: "task_done", actor: "runtime", data: { commit: "abc", pr: null } })}\n` +
      `${JSON.stringify({ ts: "2026-12-20T10:01:00.000Z", run: "run-1", task: "01.1", type: "review_verdict", actor: "runtime", data: { verdict: "APPROVE", round: 1, blocking: 0, head: "b".repeat(40) } })}\n`,
  );
  const wrongEventResult = runCli(wrongEvent, ["close", "--sprint", "1", "--dry-run"]);
  assert.equal(wrongEventResult.status, 3, wrongEventResult.stderr + wrongEventResult.stdout);
  assert.match(wrongEventResult.stderr, /head .* != event head/i);
});
