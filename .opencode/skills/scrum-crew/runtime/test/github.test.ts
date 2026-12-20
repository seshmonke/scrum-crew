import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { GitHubClient } from "../src/github.ts";
import { copyFixture, editFile, readJson, runCli, spawnCli, waitFor } from "./helpers/fixture.ts";

interface FakeGhResponse {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
}

function makeGh(responses: Record<string, FakeGhResponse | FakeGhResponse[]>): {
  binary: string;
  calls: () => string[][];
} {
  const dir = mkdtempSync(join(tmpdir(), "crew-loop-gh-"));
  const binary = join(dir, "gh");
  const log = join(dir, "calls.jsonl");
  const state = join(dir, "state.json");
  const responsesFile = join(dir, "responses.json");
  writeFileSync(responsesFile, JSON.stringify(responses));
  writeFileSync(state, JSON.stringify({}));
  writeFileSync(
    binary,
    `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const all = JSON.parse(readFileSync(${JSON.stringify(responsesFile)}, "utf8"));
const key = args.slice(0, 2).join(" ") in all ? args.slice(0, 2).join(" ") : args[0];
const entry = all[key];
let response = entry;
if (Array.isArray(entry)) {
  const counters = JSON.parse(readFileSync(${JSON.stringify(state)}, "utf8"));
  const index = counters[key] ?? 0;
  counters[key] = index + 1;
  writeFileSync(${JSON.stringify(state)}, JSON.stringify(counters));
  response = entry[Math.min(index, entry.length - 1)];
}
if (!response) {
  process.stderr.write("unexpected gh call: " + args.join(" ") + "\\n");
  process.exit(1);
}
process.stdout.write(response.stdout ?? "");
process.stderr.write(response.stderr ?? "");
process.exit(response.exitCode ?? 0);
`,
  );
  chmodSync(binary, 0o755);
  return {
    binary,
    calls: () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]),
  };
}

test("checks classifies buckets and fallback states as pass, fail or pending", async () => {
  const passGh = makeGh({
    "pr checks": { stdout: JSON.stringify([{ bucket: "pass", name: "ci" }, { bucket: "skipping", name: "docs" }]) },
  });
  const pass = await new GitHubClient(passGh.binary, process.cwd()).checks(7);
  assert.equal(pass.ok, true);
  assert.equal(pass.pending, false);
  assert.equal(pass.failed, false);

  const failGh = makeGh({
    "pr checks": {
      stdout: JSON.stringify([
        { state: "SUCCESS", name: "ci" },
        { state: "FAILURE", name: "lint" },
        { state: "CANCELLED", name: "e2e" },
        { state: "SOME_UNKNOWN_STATE", name: "other" },
      ]),
    },
  });
  const failed = await new GitHubClient(failGh.binary, process.cwd()).checks(7);
  assert.equal(failed.ok, false);
  assert.equal(failed.failed, true);
  assert.equal(failed.buckets.ci, "pass");
  assert.equal(failed.buckets.lint, "fail");
  assert.equal(failed.buckets.e2e, "cancel");

  for (const response of [
    { stdout: JSON.stringify([{ bucket: "pending", name: "ci" }]) },
    { stdout: JSON.stringify([{ state: "STALE", name: "ci" }]) },
    { stdout: "[]" },
    { stdout: "" },
    { stdout: "not-json", exitCode: 0 },
    { stdout: "", stderr: "transient", exitCode: 1 },
    { stdout: "", stderr: "no checks", exitCode: 8 },
  ]) {
    const gh = makeGh({ "pr checks": response });
    const summary = await new GitHubClient(gh.binary, process.cwd()).checks(7);
    assert.equal(summary.ok, false, JSON.stringify(response));
    assert.equal(summary.failed, false, JSON.stringify(response));
    assert.equal(summary.pending, true, JSON.stringify(response));
  }
});

test("checks treats gh spawn failure as pending instead of throwing", async () => {
  const summary = await new GitHubClient("/nonexistent/gh-binary", process.cwd()).checks(7);
  assert.equal(summary.ok, false);
  assert.equal(summary.failed, false);
  assert.equal(summary.pending, true);
  assert.match(summary.detail, /transient error/);
});

test("waitChecks retries empty checks with a bounded number of attempts", async () => {
  const gh = makeGh({ "pr checks": [{ stdout: "[]" }] });
  const summary = await new GitHubClient(gh.binary, process.cwd()).waitChecks(7, 0.02, 0.01);
  assert.equal(summary.ok, false);
  assert.equal(summary.failed, false);
  assert.equal(summary.pending, true);
  assert.match(summary.detail, /timed out/);
  const count = gh.calls().filter((args) => args[0] === "pr" && args[1] === "checks").length;
  assert.ok(count >= 2, `expected retry, got ${count}`);
  assert.ok(count <= 100, `expected bounded retry, got ${count}`);
});

test("createPr passes labels and addLabel uses gh pr edit", async () => {
  const gh = makeGh({
    "pr create": { stdout: "https://github.com/example/repo/pull/42\n" },
    "pr edit": { stdout: "" },
  });
  const client = new GitHubClient(gh.binary, process.cwd());
  const number = await client.createPr({
    base: "main",
    head: "task/01.1-answer",
    title: "Add answer",
    bodyFile: "body.md",
    labels: ["reviewed"],
  });
  assert.equal(number, 42);
  await client.addLabel(42, "reviewed");
  const calls = gh.calls();
  assert.deepEqual(calls[0], [
    "pr",
    "create",
    "--base",
    "main",
    "--head",
    "task/01.1-answer",
    "--title",
    "Add answer",
    "--body-file",
    "body.md",
    "--label",
    "reviewed",
  ]);
  assert.deepEqual(calls[1], ["pr", "edit", "42", "--add-label", "reviewed"]);
});

function setupPrFixture(checksOutput: string, extraConfig: Record<string, unknown> = {}): string {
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
      checks) printf '%s\\n' '${checksOutput}'; exit 0 ;;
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
      Object.assign(config.github, {
        enabled: true,
        binary: "./bin/gh",
        waitChecks: true,
        checkTimeoutMinutes: 0.005,
        checkPollSeconds: 0.01,
        ...extraConfig,
      });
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
  return project;
}

test("PR mode creates PR with reviewed label and adds label before waiting checks", () => {
  const project = setupPrFixture('[{"bucket":"pass","state":"SUCCESS","name":"ci"}]');
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const log = readFileSync(join(project, ".gh-calls.log"), "utf8").trim().split("\n");
  const create = log.find((line) => line.startsWith("pr create ")) ?? "";
  assert.match(create, /--label reviewed/);
  const editIndex = log.findIndex((line) => line === "pr edit 7 --add-label reviewed");
  const checksIndex = log.findIndex((line) => line.startsWith("pr checks 7 "));
  assert.ok(editIndex >= 0, log.join("\n"));
  assert.ok(checksIndex > editIndex, log.join("\n"));
});

test("empty pending checks pause with ci_pending instead of ci_red", () => {
  const project = setupPrFixture("[]");
  const result = runCli(project, ["run", "--sprint", "1"]);
  assert.equal(result.status, 4, result.stderr + result.stdout);
  const status = JSON.parse(runCli(project, ["status", "--json"]).stdout) as {
    active_run: { status: string; pause: { reason: string }; ciRedCycles: number };
  };
  assert.equal(status.active_run.status, "paused");
  assert.equal(status.active_run.pause.reason, "ci_pending");
  assert.equal(status.active_run.ciRedCycles, 0);
  const events = readFileSync(join(project, ".scrum/events.jsonl"), "utf8");
  assert.match(events, /checks_pending/);
  assert.equal(events.includes("checks_failed"), false);
  const board = readJson<{ tasks: { status: string }[] }>(project, ".scrum/board.json");
  assert.notEqual(board.tasks[0]?.status, "done");
});

test("waitChecks stops promptly when shouldStop becomes true", async () => {
  const gh = makeGh({ "pr checks": { stdout: "[]" } });
  const started = Date.now();
  const summary = await new GitHubClient(gh.binary, process.cwd()).waitChecks(
    7,
    0.005,
    0.3,
    () => Date.now() - started >= 30,
  );
  assert.equal(summary.stopped, true);
  assert.ok(Date.now() - started < 250, "stop must interrupt the poll sleep");
});

test("STOP file interrupts waiting for CI checks", async () => {
  const project = setupPrFixture("[]", { checkTimeoutMinutes: 0.01, checkPollSeconds: 2 });
  const running = spawnCli(project, ["run", "--sprint", "1"]);
  await waitFor(() => {
    const log = join(project, ".gh-calls.log");
    return existsSync(log) && readFileSync(log, "utf8").includes("pr checks 7");
  });
  writeFileSync(join(project, ".scrum/STOP"), "stop now\n");
  const result = await running.done;
  assert.equal(result.status, 5, result.stderr + result.stdout);
});
