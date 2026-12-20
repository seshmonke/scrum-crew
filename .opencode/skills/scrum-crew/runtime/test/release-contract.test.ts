import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFixture, runCli } from "./helpers/fixture.ts";

const here = dirname(fileURLToPath(import.meta.url));
const skillRoot = resolve(here, "../..");
const repoRoot = resolve(here, "../../../../..");

test("CLI version matches skill VERSION and release docs", () => {
  const version = readFileSync(join(skillRoot, "VERSION"), "utf8").trim();
  assert.equal(version, "0.13.0");
  const project = copyFixture();
  const result = runCli(project, ["--version"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), version);
  assert.match(readFileSync(join(repoRoot, "README.md"), "utf8"), /v0\.13\.0/);
  assert.match(readFileSync(join(repoRoot, "CHANGELOG.md"), "utf8"), /## v0\.13\.0/);
  assert.equal(existsSync(join(repoRoot, "docs/RAPTOR-v0.13.md")), true);
  const report = readFileSync(join(repoRoot, "docs/RAPTOR-v0.13.md"), "utf8");
  for (const generation of ["Поколение 1", "Поколение 2", "Поколение 3"]) {
    assert.match(report, new RegExp(generation));
  }
});
