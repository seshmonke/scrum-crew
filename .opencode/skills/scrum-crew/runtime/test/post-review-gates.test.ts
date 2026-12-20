import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { copyFixture, editFile, readJson, readScenario, runCli, writeScenario } from "./helpers/fixture.ts";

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

const APPROVE_REVIEW = {
  writes: [
    {
      path: "{{reviewPath}}",
      content:
        "---\ntask: \"{{task}}\"\nverdict: APPROVE\npr: null\nround: {{round}}\nreviewer: \"scrum-reviewer\"\nhead: \"{{head}}\"\nblocking: []\n---\n\n# Review\n\nApproved.\n",
    },
  ],
  exitCode: 0,
  usage: { tokens: 50, costUsd: 0.005 },
};

test("changes added by reviewer after APPROVE are rejected before merge", () => {
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = ANSWER_WORKER;
    scenario.steps["reviewer:1"] = {
      ...APPROVE_REVIEW,
      writes: [
        ...APPROVE_REVIEW.writes,
        { path: "outside/evil.txt", content: "not owned by the task\n" },
      ],
    };
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.notEqual(result.status, 0, result.stderr + result.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.notEqual(board.tasks[0]?.status, "done");
  const events = readFileSync(join(project, ".scrum/events.jsonl"), "utf8");
  assert.match(events, /outside\/|unexpected worktree changes|post-review|final tree/i);
  assert.equal(existsSync(join(project, "outside/evil.txt")), false);
});

test("changes by reviewer inside owned paths are rejected before merge", () => {
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = ANSWER_WORKER;
    scenario.steps["reviewer:1"] = {
      ...APPROVE_REVIEW,
      writes: [
        ...APPROVE_REVIEW.writes,
        {
          path: "src/large.js",
          content: Array.from({ length: 30 }, (_, index) => `export const value${index} = ${index};`).join("\n") + "\n",
        },
      ],
    };
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.notEqual(result.status, 0, result.stderr + result.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.notEqual(board.tasks[0]?.status, "done");
  assert.equal(existsSync(join(project, "src/large.js")), false);
  assert.match(readFileSync(join(project, ".scrum/events.jsonl"), "utf8"), /unexpected worktree changes after review/);
});

test("final size gate catches owned changes created during merge verify", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/loop.json", (content) => {
      const config = JSON.parse(content) as { gates?: { maxPrAdditions: number } };
      config.gates ??= { maxPrAdditions: 20 };
      config.gates.maxPrAdditions = 20;
      return `${JSON.stringify(config, null, 2)}\n`;
    });
    editFile(dir, "verify.mjs", (content) =>
      content
        .replace('import { readFileSync } from "node:fs";', 'import { existsSync, readFileSync, writeFileSync } from "node:fs";')
        .concat(
          '\nif (existsSync(".scrum/sprints/01/tasks/01.1/evidence/merge-marker.txt")) {\n  writeFileSync("src/large.js", Array.from({ length: 30 }, (_, i) => `export const value${i} = ${i};`).join("\\n") + "\\n");\n}\n',
        ),
    );
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = ANSWER_WORKER;
    scenario.steps["reviewer:1"] = {
      ...APPROVE_REVIEW,
      writes: [
        ...APPROVE_REVIEW.writes,
        { path: "{{taskDir}}/evidence/merge-marker.txt", content: "marker\n" },
      ],
    };
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.notEqual(result.status, 0, result.stderr + result.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.notEqual(board.tasks[0]?.status, "done");
  assert.equal(existsSync(join(project, "src/large.js")), false);
  assert.match(
    readFileSync(join(project, ".scrum/events.jsonl"), "utf8"),
    /review_invalidated|final tree size gate failed|PR additions/,
  );
});

test("worker tampering with brief.md is rejected and the durable brief stays intact", () => {
  let originalBrief = "";
  const project = copyFixture((dir) => {
    const briefPath = join(dir, ".scrum/sprints/01/tasks/01.1/brief.md");
    originalBrief = readFileSync(briefPath, "utf8");
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = {
      ...ANSWER_WORKER,
      writes: [
        ...ANSWER_WORKER.writes,
        { path: "{{taskDir}}/brief.md", content: `${originalBrief}\nTampered by worker.\n` },
      ],
    };
    scenario.steps["reviewer:1"] = APPROVE_REVIEW;
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.notEqual(result.status, 0, result.stderr + result.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.notEqual(board.tasks[0]?.status, "done");
  assert.equal(readFileSync(join(project, ".scrum/sprints/01/tasks/01.1/brief.md"), "utf8"), originalBrief);
  assert.match(readFileSync(join(project, ".scrum/events.jsonl"), "utf8"), /brief\.md/i);
});
