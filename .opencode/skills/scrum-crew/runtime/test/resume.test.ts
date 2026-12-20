import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { copyFixture, editFile, readJson, readScenario, runCli, writeScenario } from "./helpers/fixture.ts";

const GOOD_WORKER = {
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

const BAD_WORKER = {
  ...GOOD_WORKER,
  writes: [
    { path: "src/answer.mjs", content: "export function answer() {\n  return 41;\n}\n" },
    {
      path: "tests/answer.test.mjs",
      content:
        "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { answer } from \"../src/answer.mjs\";\n\ntest(\"answer is 42\", () => {\n  assert.equal(answer(), 42);\n});\n",
    },
    { path: "{{taskDir}}/report.md", content: "# Report\n\nTried 41.\n" },
    { path: "{{taskDir}}/handoff.md", content: "# Handoff\n\nBlocked.\n" },
    { path: "{{taskDir}}/evidence/worker.txt", content: "attempt failed\n" },
  ],
};

const APPROVE = {
  writes: [
    {
      path: "{{reviewPath}}",
      content:
        "---\ntask: \"{{task}}\"\nverdict: APPROVE\npr: null\nround: {{round}}\nreviewer: \"scrum-reviewer\"\nhead: \"{{head}}\"\nblocking: []\n---\n\n# Review\n\nApproved.\n",
    },
  ],
  exitCode: 0,
  usage: { tokens: 20, costUsd: 0.001 },
};

const REQUEST_CHANGES = {
  writes: [
    {
      path: "{{reviewPath}}",
      content:
        "---\ntask: \"{{task}}\"\nverdict: REQUEST_CHANGES\npr: null\nround: {{round}}\nreviewer: \"scrum-reviewer\"\nhead: \"{{head}}\"\nblocking:\n  - severity: P2\n    file: src/answer.mjs:1\n    finding: \"Return the requested value.\"\n---\n\n# Review\n\nFix the value.\n",
    },
  ],
  exitCode: 0,
  usage: { tokens: 20, costUsd: 0.001 },
};

function setConfig(dir: string, patch: (config: Record<string, any>) => void): void {
  editFile(dir, ".scrum/loop.json", (content) => {
    const config = JSON.parse(content) as Record<string, any>;
    patch(config);
    return `${JSON.stringify(config, null, 2)}\n`;
  });
}

function readEvents(project: string): Array<{ type: string; task?: string | null; data: Record<string, any> }> {
  return readFileSync(join(project, ".scrum/events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { type: string; task?: string | null; data: Record<string, any> });
}

test("manual resume after attempts grants an explicit extra attempt without reusing attempts", () => {
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = BAD_WORKER;
    scenario.steps["worker:2"] = BAD_WORKER;
    scenario.steps["worker:3"] = BAD_WORKER;
    scenario.steps["worker:4"] = GOOD_WORKER;
    scenario.steps["reviewer:1"] = APPROVE;
    writeScenario(dir, scenario);
  });
  const paused = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(paused.status, 4, paused.stderr + paused.stdout);
  const status = JSON.parse(runCli(project, ["status", "--json"]).stdout) as {
    active_run: { pause: { reason: string }; attempt: number; taskActiveSince: string | null; taskActiveMs: number };
  };
  assert.equal(status.active_run.pause.reason, "attempts");
  assert.equal(status.active_run.attempt, 3);
  assert.equal(status.active_run.taskActiveSince, null);
  const resumed = runCli(project, ["resume"]);
  assert.equal(resumed.status, 0, resumed.stderr + resumed.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  const events = readEvents(project);
  const attempts = events.filter((event) => event.type === "attempt_started").map((event) => event.data.attempt);
  assert.deepEqual(attempts, [1, 2, 3, 4]);
  const resumedEvent = events.find((event) => event.type === "run_resumed");
  assert.equal(resumedEvent?.data.reason, "attempts");
  assert.equal(resumedEvent?.data.granted?.attempts, 1);
  assert.equal(resumedEvent?.data.windowExtended, true);
  const extended = events.find((event) => event.type === "limit_extended");
  assert.equal(extended?.data.reason, "attempts");
  assert.equal(extended?.data.extensions?.attempts, 1);
  const finalStatus = JSON.parse(runCli(project, ["status", "--json"]).stdout) as {
    active_run: { status: string };
  };
  assert.equal(finalStatus.active_run.status, "finished");
});

test("review round history is preserved: resume after review_rounds creates a new round file", () => {
  const project = copyFixture((dir) => {
    setConfig(dir, (config) => {
      config.limits.maxAttempts = 1;
      config.limits.maxReviewRounds = 1;
    });
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = GOOD_WORKER;
    scenario.steps["reviewer:1"] = REQUEST_CHANGES;
    scenario.steps["worker:2"] = {
      ...GOOD_WORKER,
      writes: [
        { path: "src/answer.mjs", content: "// fixed after review\nexport function answer() {\n  return 42;\n}\n" },
        ...GOOD_WORKER.writes.slice(1),
      ],
    };
    scenario.steps["reviewer:2"] = APPROVE;
    writeScenario(dir, scenario);
  });
  const paused = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(paused.status, 4, paused.stderr + paused.stdout);
  const status = JSON.parse(runCli(project, ["status", "--json"]).stdout) as {
    active_run: { pause: { reason: string }; phase: string; reviewRound: number };
  };
  assert.equal(status.active_run.pause.reason, "review_rounds");
  assert.equal(status.active_run.phase, "REVIEWING");
  assert.equal(status.active_run.reviewRound, 1);
  const r1Before = readFileSync(join(project, ".scrum/reviews/01-01.1-r1.md"), "utf8");
  assert.match(r1Before, /REQUEST_CHANGES/);
  const resumed = runCli(project, ["resume"]);
  assert.equal(resumed.status, 0, resumed.stderr + resumed.stdout);
  assert.match(readFileSync(join(project, ".scrum/reviews/01-01.1-r1.md"), "utf8"), /REQUEST_CHANGES/);
  assert.equal(existsSync(join(project, ".scrum/reviews/01-01.1-r2.md")), true);
  assert.match(readFileSync(join(project, ".scrum/reviews/01-01.1-r2.md"), "utf8"), /APPROVE/);
  const events = readEvents(project);
  const resumedEvent = events.find((event) => event.type === "run_resumed");
  assert.equal(resumedEvent?.data.reason, "review_rounds");
  assert.equal(resumedEvent?.data.granted?.reviewRounds, 1);
  assert.equal(resumedEvent?.data.granted?.attempts, 1);
  const verdicts = events.filter((event) => event.type === "review_verdict").map((event) => event.data.round);
  assert.deepEqual(verdicts, [1, 2]);
  const finalStatus = JSON.parse(runCli(project, ["status", "--json"]).stdout) as {
    active_run: { status: string };
  };
  assert.equal(finalStatus.active_run.status, "finished");
});

test("question in FIXING pauses and answer resumes the same attempt with a fresh window", () => {
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = BAD_WORKER;
    scenario.steps["worker:2"] = {
      writes: [{ path: "{{taskDir}}/question.md", content: "# Question\n\nWhich value?\n" }],
      exitCode: 0,
      usage: { tokens: 5, costUsd: 0.001 },
    };
    scenario.steps["worker:2-answer"] = GOOD_WORKER;
    scenario.steps["reviewer:1"] = APPROVE;
    writeScenario(dir, scenario);
  });
  const paused = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(paused.status, 4, paused.stderr + paused.stdout);
  const status = JSON.parse(runCli(project, ["status", "--json"]).stdout) as {
    active_run: { pause: { reason: string; questionId: string }; phase: string; attempt: number; taskActiveSince: string | null };
  };
  assert.equal(status.active_run.pause.reason, "question");
  assert.equal(status.active_run.phase, "FIXING");
  assert.equal(status.active_run.attempt, 2);
  assert.equal(status.active_run.taskActiveSince, null);
  const boardPaused = readJson<{ tasks: { question?: string }[] }>(project, ".scrum/board.json");
  assert.equal(boardPaused.tasks[0]?.question, ".scrum/questions/01.md");
  const answered = runCli(project, ["answer", "01", "--text", "Use 42"]);
  assert.equal(answered.status, 0, answered.stderr + answered.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  const events = readEvents(project);
  const resumedEvent = events.find((event) => event.type === "run_resumed");
  assert.equal(resumedEvent?.data.reason, "question");
  assert.equal(resumedEvent?.data.source, "answer");
  assert.equal(resumedEvent?.data.windowExtended, true);
  assert.equal(events.filter((event) => event.type === "attempt_started" && event.data.attempt === 2).length, 2);
});

test("task_timeout pauses on active time and manual resume grants a fresh execution window", () => {
  const project = copyFixture((dir) => {
    setConfig(dir, (config) => {
      config.limits.maxTaskMinutes = 0.001;
    });
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = { ...GOOD_WORKER, sleepMs: 180 };
    scenario.steps["reviewer:1"] = APPROVE;
    writeScenario(dir, scenario);
  });
  const paused = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(paused.status, 4, paused.stderr + paused.stdout);
  const status = JSON.parse(runCli(project, ["status", "--json"]).stdout) as {
    active_run: { pause: { reason: string }; taskActiveSince: string | null; taskActiveMs: number };
  };
  assert.equal(status.active_run.pause.reason, "task_timeout");
  assert.equal(status.active_run.taskActiveSince, null);
  assert.ok(status.active_run.taskActiveMs >= 0);
  setConfig(project, (config) => {
    config.limits.maxTaskMinutes = 10;
  });
  const resumed = runCli(project, ["resume"]);
  assert.equal(resumed.status, 0, resumed.stderr + resumed.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  const events = readEvents(project);
  const resumedEvent = events.find((event) => event.type === "run_resumed");
  assert.equal(resumedEvent?.data.reason, "task_timeout");
  assert.equal(resumedEvent?.data.windowExtended, true);
  assert.equal(resumedEvent?.data.windowMinutes, 10);
});

test("attempts limit in VERIFYING resumes in FIXING with explicit extra attempt", () => {
  const project = copyFixture((dir) => {
    setConfig(dir, (config) => {
      config.limits.maxAttempts = 1;
    });
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = BAD_WORKER;
    scenario.steps["worker:2"] = GOOD_WORKER;
    scenario.steps["reviewer:1"] = APPROVE;
    writeScenario(dir, scenario);
  });
  const paused = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(paused.status, 4, paused.stderr + paused.stdout);
  const status = JSON.parse(runCli(project, ["status", "--json"]).stdout) as {
    active_run: { pause: { reason: string }; phase: string };
  };
  assert.equal(status.active_run.pause.reason, "attempts");
  assert.equal(status.active_run.phase, "VERIFYING");
  const resumed = runCli(project, ["resume"]);
  assert.equal(resumed.status, 0, resumed.stderr + resumed.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
});

test("re-picked task seeds review round from existing review files and preserves history", () => {
  const project = copyFixture((dir) => {
    mkdirSync(join(dir, ".scrum/reviews"), { recursive: true });
    writeFileSync(
      join(dir, ".scrum/reviews/01-01.1-r1.md"),
      "---\ntask: \"01.1\"\nverdict: REQUEST_CHANGES\npr: null\nround: 1\nreviewer: \"scrum-reviewer\"\nhead: \"{{head}}\"\nblocking:\n  - severity: P2\n    file: src/answer.mjs:1\n    finding: \"Old verdict.\"\n---\n\n# Old review\n",
    );
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = GOOD_WORKER;
    scenario.steps["reviewer:2"] = APPROVE;
    writeScenario(dir, scenario);
  });
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  assert.match(readFileSync(join(project, ".scrum/reviews/01-01.1-r1.md"), "utf8"), /REQUEST_CHANGES/);
  assert.equal(existsSync(join(project, ".scrum/reviews/01-01.1-r2.md")), true);
  assert.match(readFileSync(join(project, ".scrum/reviews/01-01.1-r2.md"), "utf8"), /APPROVE/);
  const events = readEvents(project);
  const verdicts = events.filter((event) => event.type === "review_verdict").map((event) => event.data.round);
  assert.deepEqual(verdicts, [2]);
});

test("ci_red pause resumes with explicit extra CI cycle, attempt and review round", () => {
  const ghScript = `#!/bin/sh
case "$1" in
  auth) exit 0 ;;
  label) printf '[{"name":"reviewed"}]\\n'; exit 0 ;;
  pr)
    case "$2" in
      list) printf '[]\\n'; exit 0 ;;
      create) printf 'https://github.com/example/repo/pull/7\\n'; exit 0 ;;
      edit) exit 0 ;;
      checks)
        if [ -f ".checks-failed-once" ]; then
          printf '[{"bucket":"pass","state":"SUCCESS","name":"ci"}]\\n'
        else
          printf failed > .checks-failed-once
          printf '[{"bucket":"fail","state":"FAILURE","name":"ci"}]\\n'
        fi
        exit 0 ;;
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
    setConfig(dir, (config) => {
      config.git.remote = "origin";
      config.github.enabled = true;
      config.github.binary = "./bin/gh";
      config.github.checkTimeoutMinutes = 5;
      config.limits.maxCiRedCycles = 1;
    });
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin/gh"), ghScript);
    chmodSync(join(dir, "bin/gh"), 0o755);
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = GOOD_WORKER;
    scenario.steps["reviewer:1"] = APPROVE;
    scenario.steps["worker:2"] = {
      ...GOOD_WORKER,
      writes: [
        { path: "src/answer.mjs", content: "// fixed after CI failure\nexport function answer() {\n  return 42;\n}\n" },
        ...GOOD_WORKER.writes.slice(1),
      ],
    };
    scenario.steps["reviewer:2"] = APPROVE;
    writeScenario(dir, scenario);
  });
  const origin = join(dirname(project), "origin.git");
  assert.equal(spawnSync("git", ["init", "--bare", origin], { encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", ["remote", "add", "origin", origin], { cwd: project, encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", ["push", "-u", "origin", "main"], { cwd: project, encoding: "utf8" }).status, 0);
  const paused = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(paused.status, 4, paused.stderr + paused.stdout);
  const status = JSON.parse(runCli(project, ["status", "--json"]).stdout) as {
    active_run: { pause: { reason: string }; ciRedCycles: number; phase: string };
  };
  assert.equal(status.active_run.pause.reason, "ci_red");
  assert.equal(status.active_run.ciRedCycles, 1);
  const resumed = runCli(project, ["resume"]);
  assert.equal(resumed.status, 0, resumed.stderr + resumed.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  const events = readEvents(project);
  const resumedEvent = events.find((event) => event.type === "run_resumed");
  assert.equal(resumedEvent?.data.reason, "ci_red");
  assert.equal(resumedEvent?.data.granted?.ciRedCycles, 1);
  assert.equal(resumedEvent?.data.granted?.attempts, 1);
  assert.equal(resumedEvent?.data.granted?.reviewRounds, 1);
  assert.ok(events.some((event) => event.type === "checks_failed"));
  assert.ok(events.some((event) => event.type === "checks_passed"));
  assert.equal(existsSync(join(project, ".scrum/reviews/01-01.1-r2.md")), true);
});

test("resume records a config change and refreshes the stored config hash", () => {
  const project = copyFixture((dir) => {
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = BAD_WORKER;
    scenario.steps["worker:2"] = BAD_WORKER;
    scenario.steps["worker:3"] = BAD_WORKER;
    scenario.steps["worker:4"] = GOOD_WORKER;
    scenario.steps["reviewer:1"] = APPROVE;
    writeScenario(dir, scenario);
  });
  const paused = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(paused.status, 4, paused.stderr + paused.stdout);
  setConfig(project, (config) => {
    config.limits.maxAttempts = 4;
  });
  const resumed = runCli(project, ["resume"]);
  assert.equal(resumed.status, 0, resumed.stderr + resumed.stdout);
  const events = readEvents(project);
  const changed = events.find((event) => event.type === "config_changed");
  assert.ok(changed, "resume must report that config changed since the run started");
  assert.equal(changed.data.changed, true);
});

test("CI failure automatically grants a bounded fix cycle even when attempts limit is reached", () => {
  const ghScript = `#!/bin/sh
case "$1" in
  auth) exit 0 ;;
  label) printf '[{"name":"reviewed"}]\\n'; exit 0 ;;
  pr)
    case "$2" in
      list) printf '[]\\n'; exit 0 ;;
      create) printf 'https://github.com/example/repo/pull/7\\n'; exit 0 ;;
      edit) exit 0 ;;
      checks)
        if [ -f ".checks-failed-once" ]; then
          printf '[{"bucket":"pass","state":"SUCCESS","name":"ci"}]\\n'
        else
          printf failed > .checks-failed-once
          printf '[{"bucket":"fail","state":"FAILURE","name":"ci"}]\\n'
        fi
        exit 0 ;;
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
    setConfig(dir, (config) => {
      config.git.remote = "origin";
      config.github.enabled = true;
      config.github.binary = "./bin/gh";
      config.github.checkTimeoutMinutes = 5;
      config.limits.maxAttempts = 1;
      config.limits.maxReviewRounds = 1;
      config.limits.maxCiRedCycles = 2;
    });
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin/gh"), ghScript);
    chmodSync(join(dir, "bin/gh"), 0o755);
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = GOOD_WORKER;
    scenario.steps["reviewer:1"] = APPROVE;
    scenario.steps["worker:2"] = {
      ...GOOD_WORKER,
      writes: [
        { path: "src/answer.mjs", content: "// fixed after CI red\nexport function answer() {\n  return 42;\n}\n" },
        ...GOOD_WORKER.writes.slice(1),
      ],
    };
    scenario.steps["reviewer:2"] = APPROVE;
    writeScenario(dir, scenario);
  });
  const origin = join(dirname(project), "origin.git");
  assert.equal(spawnSync("git", ["init", "--bare", origin], { encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", ["remote", "add", "origin", origin], { cwd: project, encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", ["push", "-u", "origin", "main"], { cwd: project, encoding: "utf8" }).status, 0);
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  const eventTypes = readEvents(project).map((event) => event.type);
  assert.ok(eventTypes.includes("checks_failed"));
  assert.ok(eventTypes.includes("checks_passed"));
  assert.ok(eventTypes.includes("limit_extended"));
});

test("CI retry pushes the fixed head and merges that exact head", () => {
  const ghScript = `#!/bin/sh
printf '%s\\n' "$*" >> .gh-calls.log
case "$1" in
  auth) exit 0 ;;
  label) printf '[{"name":"reviewed"}]\\n'; exit 0 ;;
  pr)
    case "$2" in
      list) printf '[]\\n'; exit 0 ;;
      create) printf 'https://github.com/example/repo/pull/7\\n'; exit 0 ;;
      edit) exit 0 ;;
      checks)
        if [ -f ".checks-failed-once" ]; then
          printf '[{"bucket":"pass","state":"SUCCESS","name":"ci"}]\\n'
        else
          printf failed > .checks-failed-once
          printf '[{"bucket":"fail","state":"FAILURE","name":"ci"}]\\n'
        fi
        exit 0 ;;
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
    setConfig(dir, (config) => {
      config.git.remote = "origin";
      config.github.enabled = true;
      config.github.binary = "./bin/gh";
      config.github.checkTimeoutMinutes = 5;
      config.limits.maxAttempts = 1;
      config.limits.maxReviewRounds = 1;
      config.limits.maxCiRedCycles = 2;
    });
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin/gh"), ghScript);
    chmodSync(join(dir, "bin/gh"), 0o755);
    const scenario = readScenario(dir);
    scenario.steps["worker:1"] = GOOD_WORKER;
    scenario.steps["reviewer:1"] = APPROVE;
    scenario.steps["worker:2"] = {
      ...GOOD_WORKER,
      writes: [
        { path: "src/answer.mjs", content: "// fixed head marker\nexport function answer() {\n  return 42;\n}\n" },
        ...GOOD_WORKER.writes.slice(1),
      ],
    };
    scenario.steps["reviewer:2"] = APPROVE;
    writeScenario(dir, scenario);
  });
  const origin = join(dirname(project), "origin.git");
  assert.equal(spawnSync("git", ["init", "--bare", origin], { encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", ["remote", "add", "origin", origin], { cwd: project, encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", ["push", "-u", "origin", "main"], { cwd: project, encoding: "utf8" }).status, 0);
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const remoteHead = spawnSync("git", ["--git-dir", origin, "rev-parse", "refs/heads/task/01.1-answer"], { encoding: "utf8" }).stdout.trim();
  assert.ok(remoteHead);
  const remoteSource = spawnSync("git", ["--git-dir", origin, "show", "refs/heads/task/01.1-answer:src/answer.mjs"], { encoding: "utf8" }).stdout;
  assert.match(remoteSource, /fixed head marker/);
  const mergeCall = readFileSync(join(project, ".gh-calls.log"), "utf8").trim().split("\n").find((line) => line.startsWith("pr merge "));
  assert.ok(mergeCall);
  assert.match(mergeCall, new RegExp(`--match-head-commit ${remoteHead}`));
});
