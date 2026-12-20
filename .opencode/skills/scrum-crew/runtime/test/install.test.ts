import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../../../..");
const installer = join(repoRoot, "install.sh");

function runInstall(cwd: string, args: string[]) {
  return spawnSync("bash", [installer, ...args], { cwd, encoding: "utf8", timeout: 30_000 });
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
