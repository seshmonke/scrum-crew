import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig } from "../src/config.ts";
import {
  artifactPrefix,
  changedTestFiles,
  checkArtifacts,
  checkOwnership,
  checkProtectedPaths,
  checkSize,
  isTaskArtifact,
  verifyEvidenceText,
} from "../src/gates.ts";
import type { BriefMeta } from "../src/types.ts";

const meta: BriefMeta = {
  task: "01.1",
  sprint: 1,
  slug: "answer",
  tier: "T1",
  change: "No spec change: fixture",
  owns: ["src/", "docs/file.md"],
  human_gates: [],
};

test("ownership allows owns paths and task artifacts only", () => {
  assert.deepEqual(checkOwnership(["src/a.ts", "docs/file.md"], meta, 1), []);
  assert.deepEqual(
    checkOwnership(["src/a.ts", ".scrum/sprints/01/tasks/01.1/report.md"], meta, 1),
    [],
  );
  assert.deepEqual(checkOwnership(["src/a.ts", "README.md", "docs/other.md"], meta, 1), [
    "README.md",
    "docs/other.md",
  ]);
  assert.equal(isTaskArtifact(".scrum/sprints/01/tasks/01.1/evidence/a.txt", 1, "01.1"), true);
  assert.equal(artifactPrefix(1, "01.1"), ".scrum/sprints/01/tasks/01.1/");
});

test("protected paths and test patterns use glob matching", () => {
  const config = defaultConfig();
  const changed = [
    "src/a.ts",
    ".scrum/state.json",
    ".scrum/runs/run-1/run.json",
    "openspec/specs/foo/spec.md",
    ".env.local",
    "certs/server.pem",
  ];
  assert.deepEqual(checkProtectedPaths(changed, config), [
    ".scrum/state.json",
    ".scrum/runs/run-1/run.json",
    "openspec/specs/foo/spec.md",
    ".env.local",
    "certs/server.pem",
  ]);
  assert.deepEqual(
    changedTestFiles(["src/a.ts", "tests/a.test.mjs", "packages/x/a.test.ts", "src/spec.md"], config),
    ["tests/a.test.mjs", "packages/x/a.test.ts"],
  );
});

test("size gate counts additions except exempt docs and task artifacts", () => {
  const config = defaultConfig();
  config.gates.maxPrAdditions = 10;
  const under = checkSize(
    [
      { path: "apps/web/src/a.ts", additions: 8, binary: false },
      { path: "docs/guide.md", additions: 100, binary: false },
      { path: ".scrum/sprints/01/tasks/01.1/evidence/x.txt", additions: 50, binary: false },
    ],
    config,
  );
  assert.equal(under.ok, true);
  assert.equal(under.details?.additions, 8);
  const over = checkSize(
    [
      { path: "apps/web/src/a.ts", additions: 8, binary: false },
      { path: "apps/web/src/b.ts", additions: 3, binary: false },
    ],
    config,
  );
  assert.equal(over.ok, false);
  assert.match(over.reasons[0] ?? "", /11 exceed limit 10/);
  const binary = checkSize([{ path: "apps/web/src/logo.png", additions: 0, binary: true }], config);
  assert.equal(binary.ok, true);
  assert.deepEqual(binary.details?.binaryFiles, ["apps/web/src/logo.png"]);
});

test("artifact gate requires non-empty report, handoff and evidence", () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-loop-artifacts-"));
  assert.equal(checkArtifacts(dir).ok, false);
  writeFileSync(join(dir, "report.md"), "");
  writeFileSync(join(dir, "handoff.md"), "done\n");
  mkdirSync(join(dir, "evidence"), { recursive: true });
  writeFileSync(join(dir, "evidence", "empty.txt"), "");
  const empty = checkArtifacts(dir);
  assert.equal(empty.ok, false);
  assert.ok(empty.reasons.some((reason) => reason.includes("report.md is empty")));
  assert.ok(empty.reasons.some((reason) => reason.includes("evidence/")));
  writeFileSync(join(dir, "report.md"), "report\n");
  writeFileSync(join(dir, "evidence", "verify.txt"), "ok\n");
  assert.equal(checkArtifacts(dir).ok, true);
});

test("verify evidence text records command, exit and result", () => {
  const text = verifyEvidenceText({
    command: "node verify.mjs",
    cwd: "/tmp/project",
    head: "abc",
    exitCode: 0,
    timedOut: false,
    stopped: false,
    output: "all good",
  });
  assert.match(text, /command: node verify\.mjs/);
  assert.match(text, /exit: 0/);
  assert.match(text, /result: PASS/);
  const failed = verifyEvidenceText({
    command: "false",
    cwd: "/tmp/project",
    head: null,
    exitCode: 1,
    timedOut: false,
    stopped: false,
    output: "boom",
  });
  assert.match(failed, /result: FAIL/);
});
