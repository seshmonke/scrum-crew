import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../../../..");
const installer = join(repoRoot, "install.sh");

function runInstall(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync("bash", [installer, ...args], { cwd, encoding: "utf8", timeout: 30_000, env });
}

test("install.sh copies only the supported runtime payload", () => {
  const base = mkdtempSync(join(tmpdir(), "crew-loop-install-"));
  const target = join(base, "app");
  const result = runInstall(base, ["app"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const skill = join(target, ".opencode/skills/scrum-crew");
  assert.equal(existsSync(join(skill, "SKILL.md")), true);
  assert.equal(existsSync(join(skill, "runtime/src/cli.ts")), true);
  assert.equal(existsSync(join(target, ".opencode/agents/scrum-worker.md")), true);
  for (const omitted of ["legacy", "runtime/test", "runtime/examples", "runtime/node_modules"]) {
    assert.equal(existsSync(join(skill, omitted)), false, `install payload must omit ${omitted}`);
  }
});

test("install.sh creates scaffold only when requested", () => {
  const base = mkdtempSync(join(tmpdir(), "crew-loop-install-"));
  const target = join(base, "app");
  const result = runInstall(base, ["--with-scaffold", "app"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(existsSync(join(target, "AGENTS.md")), true);
  assert.equal(existsSync(join(target, ".opencode/skills/scrum-crew/legacy")), false);
});

test("install.sh rejects unknown flags instead of silently ignoring them", () => {
  const base = mkdtempSync(join(tmpdir(), "crew-loop-install-"));
  const result = runInstall(base, ["app", "--with-scafold"]);
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /unknown|неизвестн/i);
});

test("unsupported Windows installers are removed from the repository", () => {
  assert.equal(existsSync(join(repoRoot, "install.ps1")), false);
  assert.equal(existsSync(join(repoRoot, "install.cmd")), false);
});

test("install.sh backs up old files, preserves user files and prunes stale manifest entries", () => {
  const base = mkdtempSync(join(tmpdir(), "crew-loop-install-"));
  const target = join(base, "app");
  const first = runInstall(base, ["app"]);
  assert.equal(first.status, 0, first.stderr + first.stdout);
  const skill = join(target, ".opencode/skills/scrum-crew");
  const manifest = join(skill, "INSTALL_MANIFEST");
  assert.equal(existsSync(manifest), true, "installer must write a manifest");
  writeFileSync(join(skill, "stale.md"), "old\n");
  appendFileSync(manifest, ".opencode/skills/scrum-crew/stale.md\n");
  writeFileSync(join(skill, "custom.md"), "user\n");
  writeFileSync(join(target, ".opencode/agents/scrum-worker.md"), "customized agent\n");
  const second = runInstall(base, ["app"]);
  assert.equal(second.status, 0, second.stderr + second.stdout);
  assert.equal(existsSync(join(skill, "stale.md")), false, "stale installed file must be pruned");
  assert.equal(readFileSync(join(skill, "custom.md"), "utf8"), "user\n");
  const backups = readdirSync(join(target, ".opencode")).filter((name) => name.startsWith("backup-"));
  assert.ok(backups.length >= 1, "installer must create a backup of replaced files");
  const backup = join(target, ".opencode", backups[0] ?? "");
  assert.equal(readFileSync(join(backup, "agents/scrum-worker.md"), "utf8"), "customized agent\n");
  assert.match(readFileSync(join(target, ".opencode/agents/scrum-worker.md"), "utf8"), /Исполняет|Scrum|worker/i);
});

test("install.sh rejects Node older than 26", () => {
  const base = mkdtempSync(join(tmpdir(), "crew-loop-install-"));
  const fakeBin = mkdtempSync(join(tmpdir(), "crew-loop-fake-node-"));
  const fakeNode = join(fakeBin, "node");
  writeFileSync(fakeNode, "#!/bin/sh\necho 20\n");
  chmodSync(fakeNode, 0o755);
  const run = runInstall(base, ["app"], { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ""}` });
  assert.notEqual(run.status, 0, run.stderr + run.stdout);
  assert.match(`${run.stdout}${run.stderr}`, /Node(\.js)? 26/);
});

test("install.sh removes known legacy payload from a v0.11 tree without manifest", () => {
  const base = mkdtempSync(join(tmpdir(), "crew-loop-install-"));
  const target = join(base, "app");
  const skill = join(target, ".opencode/skills/scrum-crew");
  mkdirSync(join(skill, "legacy"), { recursive: true });
  mkdirSync(join(skill, "runtime/test"), { recursive: true });
  mkdirSync(join(skill, "runtime/examples"), { recursive: true });
  mkdirSync(join(skill, "runtime/node_modules"), { recursive: true });
  writeFileSync(join(skill, "legacy/old.md"), "old\n");
  writeFileSync(join(skill, "runtime/test/old.test.ts"), "old\n");
  writeFileSync(join(skill, "runtime/examples/old.json"), "old\n");
  writeFileSync(join(skill, "runtime/node_modules/x.js"), "old\n");
  writeFileSync(join(skill, "custom.md"), "keep\n");
  mkdirSync(join(target, ".opencode/agents"), { recursive: true });
  writeFileSync(join(target, ".opencode/agents/scrum-worker.md"), "old agent\n");
  const result = runInstall(base, ["app"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  for (const omitted of ["legacy", "runtime/test", "runtime/examples", "runtime/node_modules"]) {
    assert.equal(existsSync(join(skill, omitted)), false, `${omitted} must be pruned on upgrade without manifest`);
  }
  assert.equal(readFileSync(join(skill, "custom.md"), "utf8"), "keep\n");
});

test("install.sh supports -- to pass a target starting with dash", () => {
  const base = mkdtempSync(join(tmpdir(), "crew-loop-install-"));
  const result = runInstall(base, ["--", "--app"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(existsSync(join(base, "--app/.opencode/skills/scrum-crew/SKILL.md")), true);
});
