import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { copyFixture, editFile, readJson, readScenario, runCli, spawnCli, waitFor, writeScenario } from "./helpers/fixture.ts";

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

test("validate and dry-run work on the fixture without side effects", () => {
  const project = copyFixture();
  const validate = runCli(project, ["validate"]);
  assert.equal(validate.status, 0, validate.stderr + validate.stdout);
  assert.match(validate.stdout, /crew-loop validate: OK/);
  const before = spawnSync("git", ["status", "--porcelain"], { cwd: project, encoding: "utf8" }).stdout;
  const dry = runCli(project, ["run", "--sprint", "1", "--dry-run"]);
  assert.equal(dry.status, 0, dry.stderr + dry.stdout);
  assert.match(dry.stdout, /01\.1/);
  assert.match(dry.stdout, /no changes were made/);
  const after = spawnSync("git", ["status", "--porcelain"], { cwd: project, encoding: "utf8" }).stdout;
  assert.equal(after, before);
  assert.equal(existsSync(join(project, ".scrum/runs")), false);
  assert.equal(existsSync(join(project, ".worktrees")), false);
});

test("happy path: fake adapter runs worker, verify, RED probe, review and local squash merge", () => {
  const project = copyFixture();
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const board = readJson<{ tasks: { id: string; status: string; pr: number | null }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  assert.equal(board.tasks[0]?.pr, null);
  assert.equal(readFileSync(join(project, "src/answer.mjs"), "utf8"), "export function answer() {\n  return 42;\n}\n");
  assert.equal(existsSync(join(project, ".scrum/reviews/01-01.1-r1.md")), true);
  assert.equal(existsSync(join(project, ".worktrees")), false);
  const state = readJson<{ active_run: string | null; phase: string }>(project, ".scrum/state.json");
  assert.equal(state.active_run, null);
  assert.equal(state.phase, "BUILDING");
  const events = readFileSync(join(project, ".scrum/events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; actor: string });
  const types = events.map((event) => event.type);
  for (const expected of [
    "run_started",
    "task_picked",
    "attempt_started",
    "worker_finished",
    "red_probe_passed",
    "verify_passed",
    "review_verdict",
    "merged",
    "task_done",
    "run_finished",
  ]) {
    assert.ok(types.includes(expected), `missing event ${expected}: ${types.join(",")}`);
  }
  assert.ok(events.every((event) => event.actor === "runtime"));
  const status = runCli(project, ["status", "--json"]);
  assert.equal(status.status, 0);
  const parsed = JSON.parse(status.stdout) as { active_run: { status: string; processedTasks: string[] } };
  assert.equal(parsed.active_run.status, "finished");
  assert.deepEqual(parsed.active_run.processedTasks, ["01.1"]);
  const validateAfter = runCli(project, ["validate"]);
  assert.equal(validateAfter.status, 0, validateAfter.stderr + validateAfter.stdout);
});

test("REJECT -> fix -> APPROVE runs two review rounds and finishes", () => {
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = {
      ...ANSWER_WORKER,
      writes: [
        ...ANSWER_WORKER.writes,
        { path: "src/answer.mjs", content: "export function answer() {\n  return 42;\n}\n" },
      ],
    };
    scenario.steps["reviewer:1"] = {
      writes: [
        {
          path: "{{reviewPath}}",
          content:
            "---\ntask: \"{{task}}\"\nverdict: REQUEST_CHANGES\npr: null\nround: {{round}}\nreviewer: \"scrum-reviewer\"\nhead: \"{{head}}\"\nblocking:\n  - severity: P2\n    file: src/answer.mjs:1\n    finding: \"Add a comment explaining the constant.\"\n---\n\n# Review\n\nPlease add a comment.\n",
        },
      ],
      exitCode: 0,
      usage: { tokens: 20, costUsd: 0.001 },
    };
    scenario.steps["worker:2"] = {
      writes: [
        { path: "src/answer.mjs", content: "// The answer is 42.\nexport function answer() {\n  return 42;\n}\n" },
        { path: "{{taskDir}}/report.md", content: "# Report\n\nAddressed review round 1.\n" },
        { path: "{{taskDir}}/handoff.md", content: "# Handoff\n\nDone.\n" },
        { path: "{{taskDir}}/evidence/worker-2.txt", content: "second attempt\n" },
      ],
      exitCode: 0,
      usage: { tokens: 30, costUsd: 0.002 },
    };
    scenario.steps["reviewer:2"] = APPROVE_REVIEW;
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(existsSync(join(project, ".scrum/reviews/01-01.1-r1.md")), true);
  assert.equal(existsSync(join(project, ".scrum/reviews/01-01.1-r2.md")), true);
  assert.match(readFileSync(join(project, ".scrum/reviews/01-01.1-r1.md"), "utf8"), /REQUEST_CHANGES/);
  assert.match(readFileSync(join(project, ".scrum/reviews/01-01.1-r2.md"), "utf8"), /APPROVE/);
  assert.match(readFileSync(join(project, "src/answer.mjs"), "utf8"), /answer is 42/);
  const status = runCli(project, ["status", "--json"]);
  const parsed = JSON.parse(status.stdout) as { active_run: { processedTasks: string[]; status: string } };
  assert.equal(parsed.active_run.status, "finished");
  assert.deepEqual(parsed.active_run.processedTasks, ["01.1"]);
  const reviewEvents = readFileSync(join(project, ".scrum/events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; data: Record<string, any> })
    .filter((event) => event.type === "review_verdict");
  const round1 = reviewEvents.find((event) => event.data.round === 1);
  const round2 = reviewEvents.find((event) => event.data.round === 2);
  assert.equal(round1?.data.scope, "full");
  assert.equal(round2?.data.scope, "delta");
  assert.equal(round2?.data.previousHead, round1?.data.head);
  assert.ok((round2?.data.deltaLines ?? 0) > 0);
  assert.match(String(round2?.data.head), /^[0-9a-f]{40}$/);
  assert.deepEqual(round1?.data.severity, { P0: 0, P1: 0, P2: 1, P3: 0 });
  assert.ok(typeof round1?.data.durationMs === "number");
});

test("T2 security re-review also uses delta scope and keeps its previous findings", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/sprints/01/tasks/01.1/brief.md", (content) => content.replace("tier: T1", "tier: T2"));
    const scenario = readScenario(dir);
    scenario.steps["security:1"] = {
      writes: [{
        path: "{{securityReviewPath}}",
        content:
          "---\ntask: \"{{task}}\"\nverdict: REQUEST_CHANGES\npr: null\nround: {{round}}\nreviewer: \"scrum-security-reviewer\"\nhead: \"{{head}}\"\nblocking:\n  - severity: P1\n    file: src/answer.mjs:1\n    finding: \"Fix the boundary check.\"\n---\n\n# Security review\n\n## Перепроверено\n",
      }],
      exitCode: 0,
      usage: { tokens: 10, costUsd: 0.001 },
    };
    scenario.steps["worker:2"] = {
      writes: [
        { path: "src/answer.mjs", content: "// boundary checked\nexport function answer() {\n  return 42;\n}\n" },
        { path: "{{taskDir}}/report.md", content: "# Report\n\nFixed security.\n" },
        { path: "{{taskDir}}/handoff.md", content: "# Handoff\n\nDone.\n" },
        { path: "{{taskDir}}/evidence/worker-2.txt", content: "security fix\n" },
      ],
      exitCode: 0,
      usage: { tokens: 20, costUsd: 0.002 },
    };
    scenario.steps["reviewer:2"] = {
      writes: [{
        path: "{{reviewPath}}",
        content:
          "---\ntask: \"{{task}}\"\nverdict: APPROVE\npr: null\nround: {{round}}\nreviewer: \"scrum-reviewer\"\nhead: \"{{head}}\"\nblocking: []\n---\n\n# Review\n\n## Перепроверено\n",
      }],
      exitCode: 0,
      usage: { tokens: 10, costUsd: 0.001 },
    };
    scenario.steps["security:2"] = {
      writes: [{
        path: "{{securityReviewPath}}",
        content:
          "---\ntask: \"{{task}}\"\nverdict: APPROVE\npr: null\nround: {{round}}\nreviewer: \"scrum-security-reviewer\"\nhead: \"{{head}}\"\nblocking: []\n---\n\n# Security review\n\n## Перепроверено\n",
      }],
      exitCode: 0,
      usage: { tokens: 10, costUsd: 0.001 },
    };
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const events = readFileSync(join(project, ".scrum/events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; data: Record<string, any> });
  const securityReviews = events.filter((event) => event.type === "review_verdict" && event.data.security === true);
  assert.equal(securityReviews.length, 2);
  assert.equal(securityReviews[0]?.data.scope, "full");
  assert.equal(securityReviews[1]?.data.scope, "delta");
  assert.equal(securityReviews[1]?.data.previousHead, securityReviews[0]?.data.head);
  assert.equal(securityReviews[0]?.data.severity?.P1, 1);
});

test("verify failures exhaust attempts and pause the run", () => {
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    const broken = {
      writes: [
        { path: "src/answer.mjs", content: "export function answer() {\n  return 41;\n}\n" },
        {
          path: "tests/answer.test.mjs",
          content:
            "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { answer } from \"../src/answer.mjs\";\n\ntest(\"answer is 42\", () => {\n  assert.equal(answer(), 42);\n});\n",
        },
        { path: "{{taskDir}}/report.md", content: "# Report\n\nTried 41.\n" },
        { path: "{{taskDir}}/handoff.md", content: "# Handoff\n\nBlocked.\n" },
        { path: "{{taskDir}}/evidence/attempt.txt", content: "attempt failed\n" },
      ],
      exitCode: 0,
      usage: { tokens: 10, costUsd: 0.001 },
    };
    scenario.steps["worker:1"] = broken;
    scenario.steps["worker:2"] = broken;
    scenario.steps["worker:3"] = broken;
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 4, result.stderr + result.stdout);
  const status = runCli(project, ["status", "--json"]);
  const parsed = JSON.parse(status.stdout) as {
    active_run: { status: string; pause: { reason: string }; attempt: number };
  };
  assert.equal(parsed.active_run.status, "paused");
  assert.equal(parsed.active_run.pause.reason, "attempts");
  assert.equal(parsed.active_run.attempt, 3);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.notEqual(board.tasks[0]?.status, "done");
});

test("crash during worker is recovered by resume without consuming another attempt", () => {
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = { ...ANSWER_WORKER, killOnce: true };
    scenario.steps["reviewer:1"] = APPROVE_REVIEW;
    writeScenario(dir, scenario);
  });
  const crashed = runCli(project, ["run", "--sprint", "1"]);
  assert.notEqual(crashed.status, 0);
  const state = readJson<{ active_run: string | null }>(project, ".scrum/state.json");
  assert.ok(state.active_run);
  const resumed = runCli(project, ["resume", state.active_run ?? undefined]);
  assert.equal(resumed.status, 0, resumed.stderr + resumed.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  const status = runCli(project, ["status", "--json"]);
  const parsed = JSON.parse(status.stdout) as { active_run: { status: string; processedTasks: string[] } };
  assert.equal(parsed.active_run.status, "finished");
  assert.deepEqual(parsed.active_run.processedTasks, ["01.1"]);
  const events = readFileSync(join(project, ".scrum/events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; data: { attempt?: number; key?: string } });
  const attempts = events.filter((event) => event.type === "attempt_started");
  assert.ok(attempts.every((event) => event.data.attempt === 1), JSON.stringify(attempts));
  assert.equal(events.filter((event) => event.type === "worker_finished").length, 1);
});

test("budget threshold pauses the run with exit code 6", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/loop.json", (content) => {
      const config = JSON.parse(content) as { limits: Record<string, unknown> };
      config.limits.maxTaskTokens = 100;
      config.limits.maxRunCostUsd = 1;
      return `${JSON.stringify(config, null, 2)}\n`;
    });
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = { ...ANSWER_WORKER, usage: { tokens: 95, costUsd: 0.1 } };
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 6, result.stderr + result.stdout);
  const status = runCli(project, ["status", "--json"]);
  const parsed = JSON.parse(status.stdout) as {
    active_run: { status: string; pause: { reason: string }; usage: { tokens: number } };
  };
  assert.equal(parsed.active_run.status, "paused");
  assert.equal(parsed.active_run.pause.reason, "budget");
  assert.equal(parsed.active_run.usage.tokens, 95);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.notEqual(board.tasks[0]?.status, "done");
});

test("worker question pauses the run and answer resumes it", () => {
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = {
      writes: [
        {
          path: "{{taskDir}}/question.md",
          content: "# Question\n\nWhich value should the answer return?\nOptions: 41 or 42.\n",
        },
      ],
      exitCode: 0,
      usage: { tokens: 5, costUsd: 0.001 },
    };
    scenario.steps["worker:1-answer"] = ANSWER_WORKER;
    scenario.steps["reviewer:1"] = APPROVE_REVIEW;
    writeScenario(dir, scenario);
  });
  const paused = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(paused.status, 4, paused.stderr + paused.stdout);
  const status = runCli(project, ["status", "--json"]);
  const parsed = JSON.parse(status.stdout) as { active_run: { pause: { reason: string; questionId: string } } };
  assert.equal(parsed.active_run.pause.reason, "question");
  assert.equal(parsed.active_run.pause.questionId, "01");
  assert.equal(existsSync(join(project, ".scrum/questions/01.md")), true);
  const answered = runCli(project, ["answer", "1", "--text", "Use 42"]);
  assert.equal(answered.status, 0, answered.stderr + answered.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  assert.match(readFileSync(join(project, ".scrum/questions/01.md"), "utf8"), /Use 42/);
  assert.match(readFileSync(join(project, ".scrum/events.jsonl"), "utf8"), /question_answered/);
});

test("human gate pauses before claim and approve resumes", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/sprints/01/tasks/01.1/brief.md", (content) =>
      content.replace("human_gates: []", "human_gates:\n  - concept"),
    );
  });
  const paused = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(paused.status, 4, paused.stderr + paused.stdout);
  const status = runCli(project, ["status", "--json"]);
  const parsed = JSON.parse(status.stdout) as { active_run: { pause: { reason: string; gates: string[] }; taskId: string | null } };
  assert.equal(parsed.active_run.pause.reason, "human_gate");
  assert.deepEqual(parsed.active_run.pause.gates, ["concept"]);
  assert.equal(parsed.active_run.taskId, null);
  const boardBefore = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.equal(boardBefore.tasks[0]?.status, "ready");
  const approved = runCli(project, ["approve", "01.1", "--reason", "accepted"]);
  assert.equal(approved.status, 0, approved.stderr + approved.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  assert.equal(existsSync(join(project, ".scrum/approvals/01.1.json")), true);
});

test("onLimit=defer defers the task and finishes the run", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/loop.json", (content) => {
      const config = JSON.parse(content) as { limits: Record<string, unknown>; onLimit: string };
      config.limits.maxAttempts = 1;
      config.onLimit = "defer";
      return `${JSON.stringify(config, null, 2)}\n`;
    });
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = {
      writes: [
        { path: "src/answer.mjs", content: "export function answer() {\n  return 41;\n}\n" },
        {
          path: "tests/answer.test.mjs",
          content:
            "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { answer } from \"../src/answer.mjs\";\n\ntest(\"answer is 42\", () => assert.equal(answer(), 42));\n",
        },
        { path: "{{taskDir}}/report.md", content: "# Report\n\nFailed.\n" },
        { path: "{{taskDir}}/handoff.md", content: "# Handoff\n\nDeferred.\n" },
        { path: "{{taskDir}}/evidence/a.txt", content: "evidence\n" },
      ],
      exitCode: 0,
    };
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const board = readJson<{ tasks: { status: string; reason: string }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "deferred");
  assert.match(board.tasks[0]?.reason ?? "", /attempts/);
  assert.match(readFileSync(join(project, ".scrum/events.jsonl"), "utf8"), /deferred/);
});

test("T2 task requires a security reviewer APPROVE artifact", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/sprints/01/tasks/01.1/brief.md", (content) => content.replace("tier: T1", "tier: T2"));
    const scenario = readScenario(dir);
    scenario.steps["security:1"] = {
      writes: [
        {
          path: "{{securityReviewPath}}",
          content:
            "---\ntask: \"{{task}}\"\nverdict: APPROVE\npr: null\nround: {{round}}\nreviewer: \"scrum-security-reviewer\"\nhead: \"{{head}}\"\nblocking: []\n---\n\n# Security review\n\nNo authz or PII issues.\n",
        },
      ],
      exitCode: 0,
      usage: { tokens: 10, costUsd: 0.001 },
    };
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(existsSync(join(project, ".scrum/reviews/01-01.1-security-r1.md")), true);
  const events = readFileSync(join(project, ".scrum/events.jsonl"), "utf8");
  assert.match(events, /"security":true/);
});

test("invalid review frontmatter fails closed", () => {
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    scenario.steps["reviewer:1"] = {
      writes: [
        {
          path: "{{reviewPath}}",
          content:
            "---\ntask: \"{{task}}\"\nverdict: REQUEST_CHANGES\npr: null\nround: {{round}}\nreviewer: \"scrum-reviewer\"\nhead: \"{{head}}\"\nblocking: []\n---\n\nInvalid.\n",
        },
      ],
      exitCode: 0,
    };
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 4, result.stderr + result.stdout);
  const status = runCli(project, ["status", "--json"]);
  const parsed = JSON.parse(status.stdout) as { active_run: { status: string; lastError: string } };
  assert.equal(parsed.active_run.status, "escalated");
  assert.match(parsed.active_run.lastError, /blocking/);
});

test("RED probe fails closed when the new test already passes on the base commit", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/loop.json", (content) => {
      const config = JSON.parse(content) as { limits: Record<string, unknown> };
      config.limits.maxAttempts = 1;
      return `${JSON.stringify(config, null, 2)}\n`;
    });
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = {
      writes: [
        { path: "src/answer.mjs", content: "export function answer() {\n  return 42;\n}\n" },
        {
          path: "tests/answer.test.mjs",
          content:
            "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\n\ntest(\"trivial\", () => assert.equal(1 + 1, 2));\n",
        },
        { path: "{{taskDir}}/report.md", content: "# Report\n\nNo red test.\n" },
        { path: "{{taskDir}}/handoff.md", content: "# Handoff\n\nNo red test.\n" },
        { path: "{{taskDir}}/evidence/a.txt", content: "evidence\n" },
      ],
      exitCode: 0,
    };
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 4, result.stderr + result.stdout);
  const status = JSON.parse(runCli(project, ["status", "--json"]).stdout) as {
    active_run: { status: string; pause: { reason: string }; lastError: string };
  };
  assert.equal(status.active_run.status, "paused");
  assert.equal(status.active_run.pause.reason, "attempts");
  assert.match(status.active_run.lastError, /RED probe/);
});

test("init creates missing control files and never overwrites loop.json without --force", () => {
  const base = mkdtempSync(join(tmpdir(), "crew-loop-init-"));
  const created = runCli(base, ["init"]);
  assert.equal(created.status, 0, created.stderr + created.stdout);
  assert.equal(existsSync(join(base, ".scrum/loop.json")), true);
  assert.equal(existsSync(join(base, ".scrum/state.json")), true);
  const original = readFileSync(join(base, ".scrum/loop.json"), "utf8");
  writeFileSync(join(base, ".scrum/loop.json"), `${original.slice(0, -2)}\n}\n`);
  const skipped = runCli(base, ["init"]);
  assert.equal(skipped.status, 0);
  assert.match(skipped.stdout, /skip \(exists\)/);
  const forced = runCli(base, ["init", "--force"]);
  assert.equal(forced.status, 0);
  assert.match(forced.stdout, /created: \.scrum\/loop\.json/);
});

test("soft stop finishes the current step and exits 5", async () => {
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = { ...ANSWER_WORKER, sleepMs: 1200 };
    scenario.steps["reviewer:1"] = APPROVE_REVIEW;
    writeScenario(dir, scenario);
  });
  const run = spawnCli(project, ["run", "--sprint", "1"]);
  await waitFor(() => existsSync(join(project, ".scrum/locks/run.lock")));
  await new Promise((resolveWait) => setTimeout(resolveWait, 300));
  const stop = runCli(project, ["stop", "--reason", "test soft stop"]);
  assert.equal(stop.status, 0, stop.stderr + stop.stdout);
  const result = await run.done;
  assert.equal(result.status, 5, result.stderr + result.stdout);
  const status = JSON.parse(runCli(project, ["status", "--json"]).stdout) as {
    active_run: { status: string; stopReason: string };
  };
  assert.equal(status.active_run.status, "stopped");
  assert.match(status.active_run.stopReason, /soft stop/);
});

test("STOP file interrupts a running worker", async () => {
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = { ...ANSWER_WORKER, sleepMs: 5000 };
    scenario.steps["reviewer:1"] = APPROVE_REVIEW;
    writeScenario(dir, scenario);
  });
  const run = spawnCli(project, ["run", "--sprint", "1"]);
  await waitFor(() => existsSync(join(project, ".scrum/locks/run.lock")));
  await waitFor(() => {
    const runsDir = join(project, ".scrum/runs");
    if (!existsSync(runsDir)) return false;
    const ids = readdirSync(runsDir);
    if (ids.length === 0) return false;
    try {
      const runState = JSON.parse(readFileSync(join(runsDir, ids[0] ?? "", "run.json"), "utf8")) as {
        currentStep: { name?: string } | null;
      };
      return runState.currentStep?.name?.startsWith("worker:") === true;
    } catch {
      return false;
    }
  });
  writeFileSync(join(project, ".scrum/STOP"), "stop now\n");
  const result = await run.done;
  assert.equal(result.status, 5, result.stderr + result.stdout);
  const status = JSON.parse(runCli(project, ["status", "--json"]).stdout) as {
    active_run: { status: string; stopReason: string };
  };
  assert.equal(status.active_run.status, "stopped");
  assert.equal(status.active_run.stopReason, "STOP file");
});

test("PR mode pushes, labels, waits for checks and squash-merges through gh", () => {
  const ghScript = `#!/bin/sh
case "$1" in
  auth) exit 0 ;;
  label) printf '[{"name":"reviewed"}]\\n'; exit 0 ;;
  pr)
    case "$2" in
      list) printf '[]\\n'; exit 0 ;;
      create) printf 'https://github.com/example/repo/pull/7\\n'; exit 0 ;;
      edit) exit 0 ;;
      checks) printf '[{"bucket":"pass","state":"SUCCESS","name":"ci"}]\\n'; exit 0 ;;
      view)
        if [ -f ".fake-gh-merged" ]; then
          printf '{"number":7,"state":"MERGED","mergeCommit":{"oid":"deadbeef"},"headRefOid":"x","url":"u"}\\n'
        else
          printf '{"number":7,"state":"OPEN","mergeCommit":null,"headRefOid":"x","url":"u"}\\n'
        fi
        exit 0 ;;
      merge) printf merged > .fake-gh-merged; exit 0 ;;
    esac ;;
esac
exit 1
`;
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/loop.json", (content) => {
      const config = JSON.parse(content) as {
        git: Record<string, unknown>;
        github: Record<string, unknown>;
      };
      config.git.remote = "origin";
      config.github.enabled = true;
      config.github.binary = "./bin/gh";
      return `${JSON.stringify(config, null, 2)}\n`;
    });
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin/gh"), ghScript);
    chmodSync(join(dir, "bin/gh"), 0o755);
  });
  const origin = join(dirname(project), "origin.git");
  assert.equal(spawnSync("git", ["init", "--bare", origin], { encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", ["remote", "add", "origin", origin], { cwd: project, encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", ["push", "-u", "origin", "main"], { cwd: project, encoding: "utf8" }).status, 0);
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const board = readJson<{ tasks: { status: string; pr: number }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  assert.equal(board.tasks[0]?.pr, 7);
  const events = readFileSync(join(project, ".scrum/events.jsonl"), "utf8");
  for (const type of ["pr_opened", "checks_passed", "merged"]) {
    assert.match(events, new RegExp(type));
  }
  const remoteBranches = spawnSync("git", ["ls-remote", "--heads", "origin", "task/01.1-answer"], {
    cwd: project,
    encoding: "utf8",
  }).stdout;
  assert.match(remoteBranches, /refs\/heads\/task\/01\.1-answer/);
  assert.equal(existsSync(join(project, ".fake-gh-merged")), true);
  assert.equal(existsSync(join(project, ".worktrees")), false);
});

test("STOP file stops the run and blocks validate", () => {
  const project = copyFixture();
  // A STOP file committed in the fixture is visible to validate before any run.
  runCli(project, ["init"]);
  spawnSync("git", ["add", "-A"], { cwd: project });
  const validate = runCli(project, ["validate"]);
  assert.equal(validate.status, 0);
  // Creating STOP makes preflight fail when the working tree would otherwise be clean.
  writeFileSync(join(project, ".scrum/STOP"), "stop\n");
  const stopped = runCli(project, ["validate"]);
  assert.equal(stopped.status, 3);
  assert.match(stopped.stderr, /\.scrum\/STOP/);
});

test("zero budget limit blocks spending before any agent step", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/loop.json", (content) => {
      const config = JSON.parse(content) as { limits: Record<string, unknown> };
      config.limits.maxTaskTokens = 0;
      return `${JSON.stringify(config, null, 2)}\n`;
    });
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 6, result.stderr + result.stdout);
  const events = readFileSync(join(project, ".scrum/events.jsonl"), "utf8");
  assert.equal(events.includes("worker_finished"), false);
  assert.equal(existsSync(join(project, "src/answer.mjs")), false);
});

test("sprint budget limit is enforced and by_role is populated", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/budget.json", (content) => {
      const budget = JSON.parse(content) as Record<string, unknown>;
      budget.sprint_limit_tokens = 50;
      return `${JSON.stringify(budget, null, 2)}\n`;
    });
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 6, result.stderr + result.stdout);
  const status = JSON.parse(runCli(project, ["status", "--json"]).stdout) as {
    active_run: { pause: { reason: string } };
  };
  assert.equal(status.active_run.pause.reason, "budget");
  const budget = readJson<{ by_role: Record<string, { tokens: number; cost_usd: number }> }>(project, ".scrum/budget.json");
  assert.equal(budget.by_role.worker?.tokens, 100);
  assert.equal(budget.by_role.worker?.cost_usd, 0.01);
});
