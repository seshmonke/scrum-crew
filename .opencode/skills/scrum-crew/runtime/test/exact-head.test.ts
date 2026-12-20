import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { copyFixture, readJson, readScenario, runCli, writeScenario } from "./helpers/fixture.ts";

const ANSWER_WORKER = {
  writes: [
    { path: "src/answer.mjs", content: "export function answer() {\n  return 42;\n}\n" },
    {
      path: "tests/answer.test.mjs",
      content:
        "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { answer } from \"../src/answer.mjs\";\n\ntest(\"answer is 42\", () => {\n  assert.equal(answer(), 42);\n});\n",
    },
    { path: "{{taskDir}}/report.md", content: "# Report\n\nImplemented and verified.\n" },
    { path: "{{taskDir}}/handoff.md", content: "# Handoff\n\nDone.\n" },
    { path: "{{taskDir}}/evidence/worker.txt", content: "worker evidence\n" },
  ],
  exitCode: 0,
  usage: { tokens: 100, costUsd: 0.01 },
};

function advanceBaseOnFirstVerify(changeSource: boolean): (content: string) => string {
  return (content) => content.replace(
    'import { execFileSync } from "node:child_process";',
    'import { execFileSync } from "node:child_process";\nimport { existsSync, writeFileSync, mkdirSync } from "node:fs";\nimport { dirname, join, resolve } from "node:path";',
  ).concat(`
const commonDir = resolve(process.cwd(), execFileSync("git", ["rev-parse", "--git-common-dir"], { encoding: "utf8" }).trim());
const marker = join(commonDir, "base-advanced");
if (!existsSync(marker)) {
  writeFileSync(marker, "1\\n");
  const root = dirname(commonDir);
  const target = jo${changeSource ? 'in(root, "src/answer.mjs")' : 'in(root, "docs/base-change.md")'};
  if (${changeSource ? "true" : "false"}) {
    writeFileSync(target, "// base change\\n" + readFileSync(target, "utf8"));
  } else {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, "# Base change\\n");
  }
  const relative = ${changeSource ? '"src/answer.mjs"' : '"docs/base-change.md"'};
  execFileSync("git", ["-C", root, "add", relative]);
  execFileSync("git", ["-C", root, "commit", "-m", "advance base"]);
}
`);
}

test("review events and frontmatter carry the exact head and a clean rebase keeps the approved diff", () => {
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = ANSWER_WORKER;
    writeScenario(dir, scenario);
    writeFileSync(join(dir, "verify.mjs"), advanceBaseOnFirstVerify(false)(readFileSync(join(dir, "verify.mjs"), "utf8")));
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const reviews = readFileSync(join(project, ".scrum/reviews/01-01.1-r1.md"), "utf8");
  const head = /^head:\s*"([0-9a-f]{40})"$/m.exec(reviews)?.[1];
  assert.ok(head, "review frontmatter must contain a full head");
  const events = readFileSync(join(project, ".scrum/events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; data: Record<string, unknown> });
  assert.equal(events.find((event) => event.type === "review_started")?.data.head, head);
  assert.equal(events.find((event) => event.type === "review_verdict")?.data.head, head);
  assert.equal(existsSync(join(project, "docs/base-change.md")), true);
  const board = readJson<{ tasks: Array<{ status: string }> }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
});

test("a rebase that changes the task diff invalidates APPROVE and blocks merge", () => {
  const project = copyFixture((dir) => {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src/answer.mjs"), "export function answer() {\n  return 41;\n}\n");
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = ANSWER_WORKER;
    writeScenario(dir, scenario);
    writeFileSync(join(dir, "verify.mjs"), advanceBaseOnFirstVerify(true)(readFileSync(join(dir, "verify.mjs"), "utf8")));
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.notEqual(result.status, 0);
  const board = readJson<{ tasks: Array<{ status: string }> }>(project, ".scrum/board.json");
  assert.notEqual(board.tasks[0]?.status, "done");
  const events = readFileSync(join(project, ".scrum/events.jsonl"), "utf8");
  assert.match(events, /review_invalidated/);
  assert.match(events, /content changed after review/);
  const mainSource = spawnSync("git", ["show", "main:src/answer.mjs"], { cwd: project, encoding: "utf8" }).stdout;
  assert.doesNotMatch(mainSource, /return 42/);
});
