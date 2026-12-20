import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isKnownRole, loadRoleCard, ROLE_SLUGS, rolePrompt, roleTitle } from "../src/roles.ts";
import { parseBrief } from "../src/schemas.ts";
import { copyFixture, editFile, readJson, runCli, writeJson } from "./helpers/fixture.ts";

const BRIEF = `---
task: "01.2"
sprint: 1
slug: "answer"
tier: T1
change: "No spec change: fixture"
owns:
  - "src/"
human_gates: []
---

# Brief
`;

test("role catalog maps machine slugs to role cards from roles.md", () => {
  assert.equal(isKnownRole("backend"), true);
  assert.equal(isKnownRole("frontend"), true);
  assert.equal(isKnownRole("unknown"), false);
  assert.equal(roleTitle("backend"), "Backend");
  assert.equal(roleTitle("unknown"), null);
  const card = loadRoleCard("backend");
  assert.match(card, /Backend/);
  assert.match(card, /Миссия/);
  const prompt = rolePrompt("frontend", ["react", "a11y"]);
  assert.match(prompt, /Роль: Frontend \(frontend\)/);
  assert.match(prompt, /Frontend/);
  assert.match(prompt, /Навыки: react, a11y/);
  const fallback = rolePrompt("backend");
  assert.match(fallback, /Роль: Backend \(backend\)/);
  assert.equal(fallback.includes("Навыки:"), false);
});

test("parseBrief validates optional role and skills and requires role for new tasks", () => {
  const legacy = parseBrief(BRIEF);
  assert.equal(legacy.role, undefined);
  assert.equal(legacy.skills, undefined);
  assert.throws(() => parseBrief(BRIEF, { requireRole: true }), /role is required/);
  const withRole = parseBrief(
    BRIEF.replace('human_gates: []', 'role: "backend"\nskills:\n  - "tdd"\nhuman_gates: []'),
    { requireRole: true },
  );
  assert.equal(withRole.role, "backend");
  assert.deepEqual(withRole.skills, ["tdd"]);
  assert.throws(
    () => parseBrief(BRIEF.replace('human_gates: []', 'role: "wizard"\nhuman_gates: []')),
    /role must be one of/,
  );
  assert.throws(
    () => parseBrief(BRIEF.replace('human_gates: []', 'role: "backend"\nskills: "tdd"\nhuman_gates: []')),
    /skills must be a string array/,
  );
});

test("fixture ready task receives role card, board owner hat and keeps old done briefs valid", () => {
  const project = copyFixture();
  const validate = runCli(project, ["validate"]);
  assert.equal(validate.status, 0, validate.stderr + validate.stdout);
  const run = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const board = readJson<{ tasks: { status: string; owner?: string }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  assert.equal(board.tasks[0]?.owner, "backend");
  const events = readFileSync(join(project, ".scrum/events.jsonl"), "utf8");
  assert.match(events, /"role":"backend"/);

  const legacyReady = copyFixture((dir) => {
    editFile(dir, ".scrum/sprints/01/tasks/01.1/brief.md", (content) =>
      content.replace(/role: "backend"\nskills:\n  - "tdd"\n/, ""),
    );
  });
  const readyWithoutRole = runCli(legacyReady, ["validate"]);
  assert.equal(readyWithoutRole.status, 3, readyWithoutRole.stderr + readyWithoutRole.stdout);
  assert.match(readyWithoutRole.stderr, /role is required/);
  const boardPath = join(legacyReady, ".scrum/board.json");
  const boardData = JSON.parse(readFileSync(boardPath, "utf8")) as { tasks: { status: string }[] };
  if (boardData.tasks[0]) boardData.tasks[0].status = "done";
  writeJson(legacyReady, ".scrum/board.json", boardData);
  const doneWithoutRole = runCli(legacyReady, ["validate"]);
  assert.equal(doneWithoutRole.status, 0, doneWithoutRole.stderr + doneWithoutRole.stdout);
});

test("every role slug has its own card file and prompt loads only that card", () => {
  for (const slug of ROLE_SLUGS) {
    const card = loadRoleCard(slug);
    assert.ok(card.startsWith("## "), `missing card for ${slug}`);
    assert.match(card, new RegExp(roleTitle(slug)?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") ?? slug));
    const prompt = rolePrompt(slug);
    assert.match(prompt, new RegExp(`references/roles/${slug}\\.md`));
  }
});
