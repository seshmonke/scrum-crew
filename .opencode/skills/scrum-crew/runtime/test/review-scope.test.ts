import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { defaultConfig } from "../src/config.ts";
import type { LoopContext } from "../src/loop-context.ts";
import { reviewPrompt } from "../src/loop-prompts.ts";
import { planReviewScope } from "../src/review-scope.ts";
import { Store } from "../src/store.ts";

function git(cwd: string, args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function makeContext(options: { previousHead?: string | null; previousReviewer?: string; round?: number; noPrevious?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "crew-loop-scope-"));
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "user.name", "Test"]);
  git(root, ["config", "user.email", "test@example.com"]);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/a.ts"), "export const a = 1;\n");
  writeFileSync(join(root, "tests.mjs"), "// test\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-m", "base"]);
  const previousHead = git(root, ["rev-parse", "HEAD"]);
  writeFileSync(join(root, "src/a.ts"), "export const a = 2;\nexport const b = 3;\n");
  writeFileSync(join(root, "tests.mjs"), "// test\n// more\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-m", "fix"]);
  const head = git(root, ["rev-parse", "HEAD"]);
  mkdirSync(join(root, ".scrum/reviews"), { recursive: true });
  const reviewer = options.previousReviewer ?? "scrum-reviewer";
  const security = reviewer === "scrum-security-reviewer";
  const filename = security ? "01-01.1-security-r1.md" : "01-01.1-r1.md";
  const headLine = options.previousHead === null ? "" : `head: "${options.previousHead ?? previousHead}"\n`;
  if (!options.noPrevious) {
    writeFileSync(
      join(root, ".scrum/reviews", filename),
      `---\ntask: "01.1"\nverdict: REQUEST_CHANGES\npr: null\nround: 1\nreviewer: "${reviewer}"\n${headLine}blocking:\n  - severity: P2\n    file: src/a.ts:1\n    finding: "Fix the value."\n---\n\n# Review\n`,
    );
  }
  const config = defaultConfig();
  config.review.rereviewScope = "delta";
  config.review.fullRereviewThresholdLines = 600;
  const ctx = {
    store: new Store(root),
    root,
    config,
    run: { sprint: 1, taskId: "01.1", reviewRound: options.round ?? 2, worktree: root, id: "run-1" },
    brief: { tier: "T2", change: "change-1", owns: ["src/"], task: "01.1", sprint: 1, slug: "x", human_gates: [] },
  } as unknown as LoopContext;
  return { root, previousHead, head, ctx };
}

test("round 1 is always full and second round uses delta with previous findings", async () => {
  const { ctx, head } = makeContext({ round: 2 });
  const first = await planReviewScope({ ...ctx, run: { ...ctx.run, reviewRound: 1 } } as LoopContext, false, head);
  assert.equal(first.scope, "full");
  const plan = await planReviewScope(ctx, false, head);
  assert.equal(plan.scope, "delta");
  assert.ok(plan.previousHead);
  assert.equal(plan.previousVerdict, "REQUEST_CHANGES");
  assert.equal(plan.previousFindings.length, 1);
  assert.equal(plan.deltaLines, 4);
  assert.deepEqual(plan.changedFiles.sort(), ["src/a.ts", "tests.mjs"]);
  const prompt = reviewPrompt(ctx, false, plan);
  assert.match(prompt, /Режим ревью: delta/);
  assert.match(prompt, /Fix the value\./);
  assert.match(prompt, new RegExp(plan.previousHead ?? ""));
  assert.match(prompt, new RegExp(head));
  assert.match(prompt, /## Перепроверено/);
  assert.match(prompt, /src\/a\.ts/);
});

test("threshold, full config, missing artifact, legacy head and missing head fall back to full", async () => {
  const changed = makeContext();
  changed.ctx.config.review.fullRereviewThresholdLines = 1;
  const overThreshold = await planReviewScope(changed.ctx, false, changed.head);
  assert.equal(overThreshold.scope, "full");
  assert.match(overThreshold.fallbackReason ?? "", /exceeds threshold/);

  const configuredFull = makeContext();
  configuredFull.ctx.config.review.rereviewScope = "full";
  assert.equal((await planReviewScope(configuredFull.ctx, false, configuredFull.head)).scope, "full");

  const legacy = makeContext({ previousHead: null });
  const legacyPlan = await planReviewScope(legacy.ctx, false, legacy.head);
  assert.equal(legacyPlan.scope, "full");
  assert.match(legacyPlan.fallbackReason ?? "", /legacy/);

  const missing = makeContext({ noPrevious: true });
  const missingPlan = await planReviewScope(missing.ctx, false, missing.head);
  assert.equal(missingPlan.scope, "full");
  assert.match(missingPlan.fallbackReason ?? "", /missing/);
  rmSync(join(missing.root, ".scrum"), { recursive: true, force: true });
});

test("security reviewer gets its own delta artifact and security-specific prompt", async () => {
  const { ctx, head } = makeContext({ previousReviewer: "scrum-security-reviewer" });
  const plan = await planReviewScope(ctx, true, head);
  assert.equal(plan.scope, "delta");
  assert.match(plan.previousReviewPath ?? "", /security-r1/);
  const prompt = reviewPrompt(ctx, true, plan);
  assert.match(prompt, /угроз|threat model/i);
  assert.match(prompt, /Fix the value\./);
  assert.match(prompt, /security APPROVE/);
  assert.doesNotMatch(prompt, /TDD\/RED-evidence/);
});
