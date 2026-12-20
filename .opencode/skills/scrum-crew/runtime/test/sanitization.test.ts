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

interface FakePii {
  home: string;
  file: string;
  phone: string;
  badEmail: string;
  jwt: string;
  dbUrl: string;
  privateKey: string;
}

function fakePii(): FakePii {
  const home = ["", "home", "alice", "repo"].join("/");
  return {
    home,
    file: `${home}/.worktrees/01.1-answer/src/answer.mjs`,
    phone: ["+7", "999", "000", "00", "01"].join(""),
    badEmail: ["buyer", "real.test"].join("@"),
    jwt: ["eyJ" + "a".repeat(12), "b".repeat(12), "c".repeat(12)].join("."),
    dbUrl: ["postgres://user", "pass@"].join(":") + "db.example.com/app",
    privateKey: ["-----BEGIN ", "PRIVATE KEY-----"].join(""),
  };
}

test("runtime sanitizes verify output, artifacts, reviews and events before merge", () => {
  const pii = fakePii();
  const project = copyFixture((dir) => {
    editFile(dir, "verify.mjs", (content) =>
      `${content}\nconsole.log("verify cwd ${pii.home}/project phone ${pii.phone} jwt ${pii.jwt} db ${pii.dbUrl}");\n`,
    );
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = {
      ...ANSWER_WORKER,
      writes: ANSWER_WORKER.writes.map((write) =>
        write.path === "{{taskDir}}/report.md"
          ? {
              ...write,
              content: `# Report\n\nPath ${pii.file} phone ${pii.phone} email demo@example.com ${pii.badEmail} jwt ${pii.jwt} db ${pii.dbUrl} key ${pii.privateKey}\n`,
            }
          : write,
      ).map((write) =>
        write.path === "{{taskDir}}/evidence/worker.txt"
          ? { ...write, content: `evidence path ${pii.home}/x phone ${pii.phone}\n` }
          : write,
      ),
    };
    scenario.steps["reviewer:1"] = {
      ...APPROVE_REVIEW,
      writes: [
        {
          path: "{{reviewPath}}",
          content:
            "---\ntask: \"{{task}}\"\nverdict: APPROVE\npr: null\nround: {{round}}\nreviewer: \"scrum-reviewer\"\nhead: \"{{head}}\"\nblocking: []\n---\n\n# Review\n\nPath " +
            pii.file +
            " phone " +
            pii.phone +
            "\n",
        },
      ],
    };
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const taskDir = join(project, ".scrum/sprints/01/tasks/01.1");
  const texts = [
    readFileSync(join(taskDir, "report.md"), "utf8"),
    readFileSync(join(taskDir, "handoff.md"), "utf8"),
    readFileSync(join(taskDir, "evidence/worker.txt"), "utf8"),
    readFileSync(join(taskDir, "evidence/verify-1.txt"), "utf8"),
    readFileSync(join(project, ".scrum/reviews/01-01.1-r1.md"), "utf8"),
    readFileSync(join(project, ".scrum/events.jsonl"), "utf8"),
  ];
  for (const text of texts) {
    assert.equal(text.includes(pii.home), false);
    assert.equal(text.includes(pii.phone), false);
    assert.equal(text.includes(pii.badEmail), false);
    assert.equal(text.includes(pii.jwt), false);
    assert.equal(text.includes(pii.dbUrl), false);
    assert.equal(text.includes(pii.privateKey), false);
  }
  assert.match(readFileSync(join(taskDir, "report.md"), "utf8"), /demo@example\.com/);
  assert.match(readFileSync(join(taskDir, "evidence/verify-1.txt"), "utf8"), /<path>/);
  assert.match(readFileSync(join(project, ".scrum/reviews/01-01.1-r1.md"), "utf8"), /<phone>/);
});

test("public check failure in worker files routes the task to FIXING instead of escalating", () => {
  const phone = ["+7", "999", "000", "00", "01"].join("");
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = {
      ...ANSWER_WORKER,
      writes: [
        { path: "src/answer.mjs", content: "export function answer() {\n  return 42;\n}\n" },
        {
          path: "tests/answer.test.mjs",
          content: `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { answer } from "../src/answer.mjs";\n\n// phone ${phone}\ntest("answer is 42", () => {\n  assert.equal(answer(), 42);\n});\n`,
        },
        { path: "{{taskDir}}/report.md", content: "# Report\n\nAttempt with bad test data.\n" },
        { path: "{{taskDir}}/handoff.md", content: "# Handoff\n\nDone.\n" },
        { path: "{{taskDir}}/evidence/worker.txt", content: "worker evidence\n" },
      ],
    };
    scenario.steps["worker:2"] = ANSWER_WORKER;
    scenario.steps["reviewer:1"] = APPROVE_REVIEW;
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  const events = readFileSync(join(project, ".scrum/events.jsonl"), "utf8");
  assert.match(events, /public check failed: tests\/answer\.test\.mjs:\d+: real-looking phone/);
  assert.equal(events.includes("escalated"), false);
  assert.equal(existsSync(join(project, ".scrum/STOP")), false);
  const evidence = readFileSync(join(project, ".scrum/sprints/01/tasks/01.1/evidence/verify-1.txt"), "utf8");
  assert.match(evidence, /public check failed/);
  assert.equal(evidence.includes(phone), false);
});
