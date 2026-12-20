import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultConfig, loadConfig, validateConfig } from "../src/config.ts";
import { checkSize } from "../src/gates.ts";
import type { LoopConfig } from "../src/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const skillRoot = resolve(here, "../..");

const EXPECTED_INCLUDE = ["**"];
const EXPECTED_EXCLUDE = [
  "docs/**",
  ".scrum/**",
  "openspec/**",
  "apps/api/drizzle/meta/**",
  "**/pnpm-lock.yaml",
  "**/package-lock.json",
  "**/yarn.lock",
  "**/*.md",
];

function extractArray(doc: string, key: string): string[] {
  const row = new RegExp("`" + key.replaceAll(".", "\\.") + "`[^\\n]*`(\\[[^`]+\\])`").exec(doc);
  assert.ok(row?.[1], `CONFIG.md must describe ${key}; got ${row?.[0] ?? "nothing"}`);
  return JSON.parse(row[1]) as string[];
}

test("default size policy, examples/loop.json and docs describe one include/exclude manifest", () => {
  const defaults = defaultConfig();
  assert.deepEqual(defaults.gates.sizePolicy.include, EXPECTED_INCLUDE);
  assert.deepEqual(defaults.gates.sizePolicy.exclude, EXPECTED_EXCLUDE);
  const example = JSON.parse(
    readFileSync(join(skillRoot, "runtime/examples/loop.json"), "utf8"),
  ) as LoopConfig;
  assert.deepEqual(example.gates.sizePolicy, defaults.gates.sizePolicy);
  const configDoc = readFileSync(resolve(skillRoot, "../../../docs/runtime/CONFIG.md"), "utf8");
  assert.deepEqual(extractArray(configDoc, "gates.sizePolicy.include"), EXPECTED_INCLUDE);
  assert.deepEqual(extractArray(configDoc, "gates.sizePolicy.exclude"), EXPECTED_EXCLUDE);
  assert.match(configDoc, /openspec\/\*\*/);
  assert.match(configDoc, /lockfiles/i);
  const qualityDoc = readFileSync(join(skillRoot, "references/git-quality.md"), "utf8");
  assert.match(qualityDoc, /sizePolicy/);
  assert.match(qualityDoc, /openspec\/\*\*/);
  assert.match(qualityDoc, /lockfiles/i);
});

test("size gate counts only included code+tests paths and excludes documented non-code paths", () => {
  const config = defaultConfig();
  config.gates.maxPrAdditions = 15;
  const result = checkSize(
    [
      { path: "apps/web/src/App.tsx", additions: 4, binary: false },
      { path: "packages/shared/src/a.ts", additions: 3, binary: false },
      { path: "scripts/tool.mjs", additions: 2, binary: false },
      { path: "infra/main.tf", additions: 1, binary: false },
      { path: "apps/api/drizzle/0009_test.sql", additions: 5, binary: false },
      { path: "apps/api/drizzle/meta/0009_snapshot.json", additions: 300, binary: false },
      { path: "docs/guide.md", additions: 100, binary: false },
      { path: ".scrum/sprints/01/tasks/01.1/evidence/x.txt", additions: 50, binary: false },
      { path: "openspec/changes/01/tasks.md", additions: 40, binary: false },
      { path: "pnpm-lock.yaml", additions: 500, binary: false },
      { path: "package-lock.json", additions: 500, binary: false },
      { path: "yarn.lock", additions: 500, binary: false },
      { path: "README.md", additions: 100, binary: false },
    ],
    config,
  );
  assert.equal(result.ok, true, result.reasons.join("; "));
  assert.equal(result.details?.additions, 15);
  const counted = result.details?.counted as Record<string, number>;
  assert.deepEqual(Object.keys(counted).sort(), [
    "apps/api/drizzle/0009_test.sql",
    "apps/web/src/App.tsx",
    "infra/main.tf",
    "packages/shared/src/a.ts",
    "scripts/tool.mjs",
  ]);
});

test("legacy sizeExemptPaths config is migrated on load", () => {
  const root = mkdtempSync(join(tmpdir(), "crew-loop-legacy-size-"));
  mkdirSync(join(root, ".scrum"), { recursive: true });
  writeFileSync(
    join(root, ".scrum/loop.json"),
    JSON.stringify({
      commands: { verify: "true" },
      gates: { maxPrAdditions: 900, sizeExemptPaths: ["docs/**", "apps/api/drizzle/meta/**"] },
    }),
  );
  const config = loadConfig(root);
  assert.equal(config.gates.maxPrAdditions, 900);
  assert.deepEqual(config.gates.sizePolicy.include, EXPECTED_INCLUDE);
  assert.deepEqual(config.gates.sizePolicy.exclude, ["docs/**", "apps/api/drizzle/meta/**"]);
  assert.deepEqual(validateConfig(config), []);
});

test("invalid sizePolicy is rejected by validateConfig", () => {
  const config = structuredClone(defaultConfig()) as LoopConfig;
  config.commands.verify = "true";
  config.gates.sizePolicy.include = [];
  config.gates.sizePolicy.exclude = [5 as unknown as string];
  const errors = validateConfig(config);
  assert.ok(errors.some((error) => error.includes("gates.sizePolicy.include")));
  assert.ok(errors.some((error) => error.includes("gates.sizePolicy.exclude")));
});

test("default size policy counts additions in a generic src/ project", () => {
  const config = defaultConfig();
  config.gates.maxPrAdditions = 10;
  const result = checkSize(
    [
      { path: "src/app.ts", additions: 7, binary: false },
      { path: "tests/app.test.ts", additions: 4, binary: false },
      { path: "docs/guide.md", additions: 100, binary: false },
    ],
    config,
  );
  assert.equal(result.ok, false);
  assert.equal(result.details?.additions, 11);
  const counted = result.details?.counted as Record<string, number>;
  assert.deepEqual(Object.keys(counted).sort(), ["src/app.ts", "tests/app.test.ts"]);
});
