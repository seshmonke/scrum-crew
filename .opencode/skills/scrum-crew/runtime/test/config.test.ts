import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configHash,
  defaultConfig,
  loadConfig,
  mergeConfig,
  validateConfig,
} from "../src/config.ts";
import type { LoopConfig } from "../src/types.ts";

test("default config is valid except for the project verify command", () => {
  const config = defaultConfig();
  assert.deepEqual(validateConfig(config, { requireVerify: false }), []);
  assert.ok(validateConfig(config).some((error) => error.includes("commands.verify")));
  config.commands.verify = "node verify.mjs";
  assert.deepEqual(validateConfig(config), []);
});

test("validateConfig rejects invalid limits, modes and patterns", () => {
  const config = structuredClone(defaultConfig()) as LoopConfig;
  config.commands.verify = "verify";
  config.limits.pauseAtBudgetRatio = 1.5;
  config.limits.maxAttempts = 0;
  config.wip.limit = 3;
  config.wip.ceiling = 2;
  config.agent.opencode.mode = "serve" as "run";
  config.github.mergeStrategy = "merge" as "squash";
  config.openspec.enabled = "sometimes" as "auto";
  config.gates.redProbeExpectedPattern = "[";
  config.review.rereviewScope = "sometimes" as "delta";
  config.review.fullRereviewThresholdLines = -1;
  const errors = validateConfig(config);
  for (const fragment of [
    "pauseAtBudgetRatio",
    "maxAttempts",
    "wip.limit",
    "serve is rejected",
    "only squash",
    "openspec.enabled",
    "regular expression",
    "review.rereviewScope",
    "review.fullRereviewThresholdLines",
  ]) {
    assert.ok(errors.some((error) => error.includes(fragment)), `missing error for ${fragment}: ${errors.join("; ")}`);
  }
});

test("validateConfig requires a fake scenario and a remote for GitHub mode", () => {
  const config = structuredClone(defaultConfig()) as LoopConfig;
  config.commands.verify = "verify";
  config.agent.adapter = "fake";
  config.github.enabled = true;
  config.git.remote = null;
  const errors = validateConfig(config);
  assert.ok(errors.some((error) => error.includes("scenarioFile")));
  assert.ok(errors.some((error) => error.includes("github.enabled requires git.remote")));
});

test("mergeConfig merges nested overrides and rejects unknown keys and wrong types", () => {
  const merged = mergeConfig(defaultConfig(), {
    commands: { verify: "pnpm verify" },
    git: { remote: null },
    openspec: { enabled: false },
  }) as LoopConfig;
  assert.equal(merged.commands.verify, "pnpm verify");
  assert.equal(merged.commands.redProbe, null);
  assert.equal(merged.git.remote, null);
  assert.equal(merged.openspec.enabled, false);
  assert.equal(merged.limits.maxAttempts, 3);
  assert.equal(merged.review.rereviewScope, "delta");
  assert.equal(merged.review.fullRereviewThresholdLines, 600);
  assert.throws(() => mergeConfig(defaultConfig(), { commands: { nope: true } }), /unknown key/);
  assert.throws(() => mergeConfig(defaultConfig(), { review: { nope: true } }), /unknown key/);
  assert.equal(
    (mergeConfig(defaultConfig(), { review: { rereviewScope: "full" } }) as LoopConfig).review.fullRereviewThresholdLines,
    600,
  );
  assert.throws(() => mergeConfig(defaultConfig(), { limits: { maxAttempts: "3" } }), /expected number/);
  assert.throws(() => mergeConfig(defaultConfig(), { commands: [] }), /expected object/);
  assert.throws(() => mergeConfig(defaultConfig(), { wip: { limit: [] } }), /expected number/);
});

test("loadConfig reads .scrum/loop.json and configHash is stable", () => {
  const root = mkdtempSync(join(tmpdir(), "crew-loop-config-"));
  mkdirSync(join(root, ".scrum"), { recursive: true });
  writeFileSync(join(root, ".scrum/loop.json"), JSON.stringify({ commands: { verify: "true" } }));
  const config = loadConfig(root);
  assert.equal(config.commands.verify, "true");
  assert.equal(configHash(config), configHash(structuredClone(config)));
  writeFileSync(join(root, ".scrum/loop.json"), "{broken");
  assert.throws(() => loadConfig(root), /cannot read/);
});
