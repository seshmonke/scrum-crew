import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const runtimeDir = resolve(here, "..");
const repoRoot = resolve(here, "../../../../..");

test("CI is reproducible, pinned to SHA and covers the whole runtime", () => {
  const lockPath = join(runtimeDir, "package-lock.json");
  assert.equal(existsSync(lockPath), true, "package-lock.json must be committed");
  const lock = JSON.parse(readFileSync(lockPath, "utf8")) as { lockfileVersion?: number; packages?: Record<string, unknown> };
  assert.equal(lock.lockfileVersion, 3);
  assert.ok(lock.packages?.["node_modules/typescript"]);

  const pkg = JSON.parse(readFileSync(join(runtimeDir, "package.json"), "utf8")) as {
    scripts?: Record<string, string>;
  };
  const coverage = pkg.scripts?.["test:coverage"] ?? "";
  assert.match(coverage, /src\/\*\*\/\*\.ts/);
  for (const metric of ["lines", "branches", "functions"]) {
    assert.match(coverage, new RegExp(`--test-coverage-${metric}=\\d+`), `coverage threshold ${metric} is missing`);
  }
  assert.doesNotMatch(coverage, /test-coverage-include='src\/(config|gates|machine|frontmatter|schemas)\.ts'/, "coverage must not be limited to five files");

  const ci = readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8");
  assert.match(ci, /npm ci/);
  assert.doesNotMatch(ci, /npm install/);
  assert.match(ci, /actions\/checkout@[0-9a-f]{40}/);
  assert.match(ci, /actions\/setup-node@[0-9a-f]{40}/);
  assert.match(ci, /persist-credentials:\s*false/);
  assert.match(ci, /contents:\s*read/);
  assert.match(ci, /ubuntu-latest/);
  assert.match(ci, /macos-latest/);
  assert.doesNotMatch(ci, /windows-latest/);
  assert.match(ci, /check-public\.mjs/);
  assert.match(ci, /install\.test\.ts/);
  assert.match(ci, /docs-contract\.test\.ts/);
});
