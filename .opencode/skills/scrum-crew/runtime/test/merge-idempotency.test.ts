import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { copyFixture, editFile, readJson, runCli, spawnCli } from "./helpers/fixture.ts";

function ghScript(crashOn: "label" | "merge", pidFile: string): string {
  return `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(".gh-calls.log", args.join(" ") + "\\n");
const stateFile = ".fake-gh-state.json";
let state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { pr: null, merged: false };
const pidFile = ${JSON.stringify(pidFile)};
function crashOn(trigger) {
  const marker = ".crash-" + trigger;
  if (trigger === ${JSON.stringify(crashOn)} && !existsSync(marker) && existsSync(pidFile)) {
    writeFileSync(marker, "1");
    try { process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL"); } catch {}
  }
}
const [cmd, sub] = args;
if (cmd === "auth") process.exit(0);
if (cmd === "label") { console.log(JSON.stringify([{ name: "reviewed" }])); process.exit(0); }
if (cmd === "pr") {
  if (sub === "list") {
    const stateIndex = args.indexOf("--state");
    const wanted = stateIndex >= 0 ? args[stateIndex + 1] : "open";
    if (state.pr === null) console.log("[]");
    else if (wanted === "all" || (wanted === "open" && !state.merged)) {
      console.log(JSON.stringify([{ number: 7, state: state.merged ? "MERGED" : "OPEN" }]));
    } else console.log("[]");
    process.exit(0);
  }
  if (sub === "create") {
    state.pr = 7;
    writeFileSync(stateFile, JSON.stringify(state));
    console.log("https://github.com/example/repo/pull/7");
    process.exit(0);
  }
  if (sub === "edit") {
    if (args.includes("--add-label")) crashOn("label");
    process.exit(0);
  }
  if (sub === "checks") {
    console.log(JSON.stringify([{ bucket: "pass", state: "SUCCESS", name: "ci" }]));
    process.exit(0);
  }
  if (sub === "view") {
    console.log(JSON.stringify({
      number: 7,
      state: state.merged ? "MERGED" : "OPEN",
      mergeCommit: state.merged ? { oid: "deadbeef" } : null,
      headRefOid: "x",
      url: "u",
    }));
    process.exit(0);
  }
  if (sub === "merge") {
    state.merged = true;
    writeFileSync(stateFile, JSON.stringify(state));
    crashOn("merge");
    process.exit(0);
  }
}
process.stderr.write("unexpected gh call: " + args.join(" ") + "\\n");
process.exit(1);
`;
}

function setupGhProject(crashOn: "label" | "merge"): string {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/loop.json", (content) => {
      const config = JSON.parse(content) as { git: Record<string, unknown>; github: Record<string, unknown> };
      config.git.remote = "origin";
      Object.assign(config.github, {
        enabled: true,
        binary: "./bin/gh",
        waitChecks: true,
        checkTimeoutMinutes: 0.005,
        checkPollSeconds: 0.01,
      });
      return `${JSON.stringify(config, null, 2)}\n`;
    });
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin/gh"), ghScript(crashOn, join(dirname(dir), "crew-loop-gh.pid")));
    chmodSync(join(dir, "bin/gh"), 0o755);
  });
  const origin = join(dirname(project), "origin.git");
  assert.equal(spawnSync("git", ["init", "--bare", origin], { encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", ["remote", "add", "origin", origin], { cwd: project, encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", ["push", "-u", "origin", "main"], { cwd: project, encoding: "utf8" }).status, 0);
  return project;
}

function onlyRun(project: string): Record<string, any> {
  const runsDir = join(project, ".scrum/runs");
  const ids = readdirSync(runsDir).filter((id) => existsSync(join(runsDir, id, "run.json")));
  assert.equal(ids.length, 1);
  return readJson<Record<string, any>>(project, `.scrum/runs/${ids[0]}/run.json`);
}

function ghCalls(project: string): string[] {
  return readFileSync(join(project, ".gh-calls.log"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean);
}

function events(project: string): Array<{ type: string }> {
  return readFileSync(join(project, ".scrum/events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { type: string });
}

test("PR creation is persisted before the next external effect and resume reuses the PR", async () => {
  const project = setupGhProject("label");
  const running = spawnCli(project, ["run", "--sprint", "1"]);
  writeFileSync(join(dirname(project), "crew-loop-gh.pid"), String(running.child.pid));
  const crashed = await running.done;
  assert.equal(crashed.status, null, crashed.stderr + crashed.stdout);
  const state = onlyRun(project);
  assert.equal(state.pr, 7, "PR number must be persisted immediately after creation");
  assert.equal(state.merge?.kind, "github");
  assert.equal(state.merge?.status, "pending");
  const resumed = runCli(project, ["resume"]);
  assert.equal(resumed.status, 0, resumed.stderr + resumed.stdout);
  const calls = ghCalls(project);
  assert.equal(calls.filter((line) => line.startsWith("pr create ")).length, 1);
  const board = readJson<{ tasks: { status: string; pr: number }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  assert.equal(board.tasks[0]?.pr, 7);
});

test("resume after a crash during GitHub merge does not create a duplicate PR", async () => {
  const project = setupGhProject("merge");
  const running = spawnCli(project, ["run", "--sprint", "1"]);
  writeFileSync(join(dirname(project), "crew-loop-gh.pid"), String(running.child.pid));
  const crashed = await running.done;
  assert.equal(crashed.status, null, crashed.stderr + crashed.stdout);
  const resumed = runCli(project, ["resume"]);
  assert.equal(resumed.status, 0, resumed.stderr + resumed.stdout);
  const calls = ghCalls(project);
  assert.equal(calls.filter((line) => line.startsWith("pr create ")).length, 1);
  const board = readJson<{ tasks: { status: string; pr: number }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  assert.equal(board.tasks[0]?.pr, 7);
  assert.equal(events(project).filter((event) => event.type === "merged").length, 1);
});

test("resume after a crash following local squash merge finalizes instead of escalating", async () => {
  const project = copyFixture();
  const marker = join(mkdtempSync(join(tmpdir(), "crew-loop-crash-")), "local-crash");
  const pidFile = join(dirname(project), "crew-loop.pid");
  const hook = join(project, ".git/hooks/post-commit");
  writeFileSync(
    hook,
    `#!/bin/sh
branch="$(git rev-parse --abbrev-ref HEAD)"
if [ "$branch" = "main" ] && [ ! -f ${JSON.stringify(marker)} ] && [ -f ${JSON.stringify(pidFile)} ]; then
  kill -9 "$(cat ${JSON.stringify(pidFile)})" 2>/dev/null || true
  touch ${JSON.stringify(marker)}
fi
`,
  );
  chmodSync(hook, 0o755);
  const running = spawnCli(project, ["run", "--sprint", "1"]);
  writeFileSync(pidFile, String(running.child.pid));
  const crashed = await running.done;
  assert.equal(crashed.status, null, crashed.stderr + crashed.stdout);
  const resumed = runCli(project, ["resume"]);
  assert.equal(resumed.status, 0, resumed.stderr + resumed.stdout);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.equal(board.tasks[0]?.status, "done");
  assert.equal(existsSync(join(project, "src/answer.mjs")), true);
  const mergedEvents = events(project).filter((event) => event.type === "merged");
  assert.equal(mergedEvents.length, 1);
  const final = onlyRun(project);
  assert.equal(final.status, "finished");
  const commits = spawnSync("git", ["log", "--format=%s", "main"], { cwd: project, encoding: "utf8" }).stdout
    .trim()
    .split("\n")
    .filter(Boolean);
  assert.equal(commits.filter((subject) => subject === "task 01.1: Add answer module").length, 1);
});
