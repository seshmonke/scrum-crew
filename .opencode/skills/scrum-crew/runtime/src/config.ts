import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { LoopConfig, Tier } from "./types.ts";
import { matchesAny, normalizeRelative, sha256, toPosix } from "./util.ts";

export const CONFIG_RELATIVE_PATH = ".scrum/loop.json";

export const DEFAULT_PROTECTED_PATHS = [
  ".scrum/state.json",
  ".scrum/board.json",
  ".scrum/events.jsonl",
  ".scrum/budget.json",
  ".scrum/README.md",
  ".scrum/loop.json",
  ".scrum/STOP",
  ".scrum/locks/**",
  ".scrum/runs/**",
  ".scrum/reviews/**",
  ".scrum/questions/**",
  ".scrum/approvals/**",
  ".scrum/sprints/**/tasks/**/question.md",
  "openspec/specs/**",
  ".opencode/agents/**",
  ".opencode/skills/**",
  ".env",
  ".env.*",
  "**/.env",
  "**/.env.*",
  "**/*.pem",
  "**/id_rsa",
];

export function defaultConfig(): LoopConfig {
  return {
    schema: 1,
    commands: {
      verify: null,
      verifyT0: null,
      setup: [],
      redProbe: null,
    },
    limits: {
      maxAttempts: 3,
      maxReviewRounds: 3,
      maxTaskMinutes: 60,
      commandTimeoutMinutes: 30,
      maxTaskTokens: null,
      maxRunTokens: null,
      maxTaskCostUsd: null,
      maxRunCostUsd: null,
      pauseAtBudgetRatio: 0.9,
      maxCiRedCycles: 2,
    },
    wip: {
      limit: 1,
      ceiling: 2,
    },
    onLimit: "pause",
    review: {
      rereviewScope: "delta",
      fullRereviewThresholdLines: 600,
    },
    agent: {
      adapter: "opencode",
      opencode: {
        binary: "opencode",
        mode: "run",
        workerAgent: "scrum-worker",
        reviewerAgent: "scrum-reviewer",
        securityReviewerAgent: "scrum-security-reviewer",
        workerModel: null,
        reviewerModel: null,
        securityReviewerModel: null,
      },
      fake: {
        scenarioFile: null,
      },
    },
    git: {
      baseBranch: "main",
      branchPrefix: "task/",
      worktreeDir: ".worktrees",
      remote: "origin",
    },
    github: {
      enabled: false,
      binary: "gh",
      mergeStrategy: "squash",
      waitChecks: true,
      checkTimeoutMinutes: 30,
      checkPollSeconds: 10,
      reviewedLabel: "reviewed",
    },
    openspec: {
      enabled: "auto",
      binary: "openspec",
    },
    gates: {
      maxPrAdditions: 1200,
      sizePolicy: {
        include: ["**"],
        exclude: [
          "docs/**",
          ".scrum/**",
          "openspec/**",
          "apps/api/drizzle/meta/**",
          "**/pnpm-lock.yaml",
          "**/package-lock.json",
          "**/yarn.lock",
          "**/*.md",
        ],
      },
      preflight: {
        schemaPaths: ["src", "packages/shared/src", "apps/api/src"],
        backlogPath: "docs/tasks/backlog.md",
      },
      protectedPaths: [...DEFAULT_PROTECTED_PATHS],
      testPathPatterns: [
        "**/*.test.*",
        "**/*.spec.*",
        "test/**",
        "tests/**",
        "**/__tests__/**",
      ],
      redEvidenceTiers: ["T1", "T2"],
      securityReviewTiers: ["T2"],
      redProbeExpectedPattern: null,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function mergeConfig(base: unknown, override: unknown, path = "config"): unknown {
  if (override === undefined) return base;
  if (Array.isArray(base)) {
    if (!Array.isArray(override)) throw new Error(`${path}: expected array`);
    return override;
  }
  if (isRecord(base)) {
    if (!isRecord(override)) throw new Error(`${path}: expected object`);
    const result: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(override)) {
      if (!Object.hasOwn(base, key)) throw new Error(`${path}.${key}: unknown key`);
      result[key] = mergeConfig(base[key], value, `${path}.${key}`);
    }
    return result;
  }
  if (path === "config.openspec.enabled" && typeof override === "boolean") {
    return override;
  }
  if (override === null && (base === null || typeof base === "string" || typeof base === "number")) {
    return null;
  }
  if (base === null) {
    if (typeof override === "string") return override;
    if (typeof override === "number" && Number.isFinite(override)) return override;
    throw new Error(`${path}: expected string, number or null`);
  }
  if (typeof base !== typeof override) {
    throw new Error(`${path}: expected ${typeof base}`);
  }
  return override;
}

function migrateLegacyConfig(raw: unknown): unknown {
  if (!isRecord(raw) || !isRecord(raw.gates)) return raw;
  if (!Object.hasOwn(raw.gates, "sizeExemptPaths")) return raw;
  if (Object.hasOwn(raw.gates, "sizePolicy")) {
    throw new Error("config.gates: use either legacy sizeExemptPaths or sizePolicy, not both");
  }
  const legacy = raw.gates.sizeExemptPaths;
  if (!Array.isArray(legacy) || legacy.some((entry) => typeof entry !== "string")) {
    throw new Error("config.gates.sizeExemptPaths: expected string array");
  }
  const { sizeExemptPaths: _legacy, ...rest } = raw.gates;
  return {
    ...raw,
    gates: {
      ...rest,
      sizePolicy: {
        include: [...defaultConfig().gates.sizePolicy.include],
        exclude: [...(legacy as string[])],
      },
    },
  };
}

export function loadConfig(root: string): LoopConfig {
  const path = join(root, CONFIG_RELATIVE_PATH);
  let raw: unknown;
  try {
    raw = migrateLegacyConfig(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    throw new Error(`cannot read ${CONFIG_RELATIVE_PATH}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const merged = mergeConfig(defaultConfig(), raw) as LoopConfig;
  return merged;
}

export function configHash(config: LoopConfig): string {
  return sha256(JSON.stringify(config));
}

function isSafeRelativeConfigPath(value: string): boolean {
  if (value.trim() === "" || value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
    return false;
  }
  return !value.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
}

export function sizePolicyMatchesFiles(root: string, config: LoopConfig): boolean {
  const policy = config.gates.sizePolicy;
  const visit = (dir: string): boolean => {
    if (!existsSync(dir)) return false;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if ([".git", "node_modules", ".worktrees", "dist", "coverage"].includes(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (visit(full)) return true;
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = toPosix(normalizeRelative(relative(root, full)));
      if (matchesAny(rel, policy.include) && !matchesAny(rel, policy.exclude)) return true;
    }
    return false;
  };
  if (typeof root !== "string" || !existsSync(root) || !statSync(root).isDirectory()) return false;
  return visit(root);
}

export function validateConfig(config: LoopConfig, options: { requireVerify?: boolean } = {}): string[] {
  const errors: string[] = [];
  const push = (message: string): void => {
    errors.push(message);
  };
  const positive = (value: number, name: string): void => {
    if (!Number.isFinite(value) || value <= 0) push(`${name} must be > 0`);
  };
  const positiveInt = (value: number, name: string): void => {
    if (!Number.isInteger(value) || value <= 0) push(`${name} must be a positive integer`);
  };
  const nonEmpty = (value: string, name: string): void => {
    if (typeof value !== "string" || value.trim() === "") push(`${name} must be a non-empty string`);
  };

  if (config.schema !== 1) push("schema must be 1");
  if (config.commands.verify === null) {
    if (options.requireVerify !== false) push("commands.verify must be configured");
  } else {
    nonEmpty(config.commands.verify, "commands.verify");
  }
  if (config.commands.verifyT0 !== null) nonEmpty(config.commands.verifyT0, "commands.verifyT0");
  if (config.commands.redProbe !== null) nonEmpty(config.commands.redProbe, "commands.redProbe");
  if (!Array.isArray(config.commands.setup)) push("commands.setup must be an array");
  else config.commands.setup.forEach((command, index) => nonEmpty(command, `commands.setup[${index}]`));

  positiveInt(config.limits.maxAttempts, "limits.maxAttempts");
  positiveInt(config.limits.maxReviewRounds, "limits.maxReviewRounds");
  positive(config.limits.maxTaskMinutes, "limits.maxTaskMinutes");
  positive(config.limits.commandTimeoutMinutes, "limits.commandTimeoutMinutes");
  positiveInt(config.limits.maxCiRedCycles, "limits.maxCiRedCycles");
  if (!(config.limits.pauseAtBudgetRatio > 0 && config.limits.pauseAtBudgetRatio <= 1)) {
    push("limits.pauseAtBudgetRatio must be in (0, 1]");
  }
  const nullableNumber = (value: number | null, name: string): void => {
    if (value !== null && (!Number.isFinite(value) || value < 0)) push(`${name} must be >= 0 or null`);
  };
  nullableNumber(config.limits.maxTaskTokens, "limits.maxTaskTokens");
  nullableNumber(config.limits.maxRunTokens, "limits.maxRunTokens");
  nullableNumber(config.limits.maxTaskCostUsd, "limits.maxTaskCostUsd");
  nullableNumber(config.limits.maxRunCostUsd, "limits.maxRunCostUsd");

  positiveInt(config.wip.limit, "wip.limit");
  positiveInt(config.wip.ceiling, "wip.ceiling");
  if (config.wip.limit > config.wip.ceiling) push("wip.limit must be <= wip.ceiling");
  if (config.wip.ceiling > 6) push("wip.ceiling must be <= 6");
  if (!["pause", "defer"].includes(config.onLimit)) push("onLimit must be pause or defer");
  if (!["delta", "full"].includes(config.review.rereviewScope)) {
    push("review.rereviewScope must be delta or full");
  }
  if (!Number.isInteger(config.review.fullRereviewThresholdLines) || config.review.fullRereviewThresholdLines < 0) {
    push("review.fullRereviewThresholdLines must be a non-negative integer");
  }

  if (!["opencode", "fake"].includes(config.agent.adapter)) push("agent.adapter must be opencode or fake");
  if (config.agent.opencode.mode !== "run") {
    push("agent.opencode.mode: only run is supported; serve is rejected");
  }
  nonEmpty(config.agent.opencode.binary, "agent.opencode.binary");
  nonEmpty(config.agent.opencode.workerAgent, "agent.opencode.workerAgent");
  nonEmpty(config.agent.opencode.reviewerAgent, "agent.opencode.reviewerAgent");
  nonEmpty(config.agent.opencode.securityReviewerAgent, "agent.opencode.securityReviewerAgent");
  for (const [key, value] of Object.entries({
    workerModel: config.agent.opencode.workerModel,
    reviewerModel: config.agent.opencode.reviewerModel,
    securityReviewerModel: config.agent.opencode.securityReviewerModel,
  })) {
    if (value !== null) nonEmpty(value, `agent.opencode.${key}`);
  }
  if (config.agent.adapter === "fake" && !config.agent.fake.scenarioFile) {
    push("agent.fake.scenarioFile must be configured for the fake adapter");
  }

  nonEmpty(config.git.baseBranch, "git.baseBranch");
  nonEmpty(config.git.branchPrefix, "git.branchPrefix");
  nonEmpty(config.git.worktreeDir, "git.worktreeDir");
  const worktreeDir = typeof config.git.worktreeDir === "string" ? config.git.worktreeDir.replace(/\/+$/, "") : "";
  const worktreeSegments = worktreeDir.split("/");
  if (
    worktreeDir === "" ||
    worktreeDir === "." ||
    worktreeDir.startsWith("/") ||
    /^[A-Za-z]:/.test(worktreeDir) ||
    config.git.worktreeDir.includes("\\") ||
    worktreeSegments.some((segment) => segment === "" || segment === "." || segment === "..") ||
    [".git", ".scrum"].includes(worktreeSegments[0] ?? "")
  ) {
    push("git.worktreeDir must be a relative path inside the repository (not root, .git or .scrum)");
  }
  if (config.git.remote !== null) nonEmpty(config.git.remote, "git.remote");

  if (typeof config.github.enabled !== "boolean") push("github.enabled must be boolean");
  nonEmpty(config.github.binary, "github.binary");
  if (config.github.mergeStrategy !== "squash") push("github.mergeStrategy: only squash is supported");
  if (config.github.enabled && config.git.remote === null) {
    push("github.enabled requires git.remote");
  }
  nonEmpty(config.github.reviewedLabel, "github.reviewedLabel");
  positive(config.github.checkTimeoutMinutes, "github.checkTimeoutMinutes");
  positive(config.github.checkPollSeconds, "github.checkPollSeconds");

  if (![true, false, "auto"].includes(config.openspec.enabled)) {
    push("openspec.enabled must be true, false or auto");
  }
  nonEmpty(config.openspec.binary, "openspec.binary");

  positiveInt(config.gates.maxPrAdditions, "gates.maxPrAdditions");
  for (const key of ["include", "exclude"] as const) {
    const values = config.gates.sizePolicy?.[key];
    if (!Array.isArray(values) || values.length === 0 || values.some((value) => typeof value !== "string" || value === "")) {
      push(`gates.sizePolicy.${key} must be a non-empty array of non-empty strings`);
    }
  }
  const preflight = config.gates.preflight;
  if (
    !preflight ||
    !Array.isArray(preflight.schemaPaths) ||
    preflight.schemaPaths.length === 0 ||
    preflight.schemaPaths.some((value) => typeof value !== "string" || !isSafeRelativeConfigPath(value))
  ) {
    push("gates.preflight.schemaPaths must be a non-empty array of safe relative paths");
  }
  if (typeof preflight?.backlogPath !== "string" || !isSafeRelativeConfigPath(preflight.backlogPath)) {
    push("gates.preflight.backlogPath must be a safe relative path");
  }
  for (const [key, values] of Object.entries({
    protectedPaths: config.gates.protectedPaths,
    testPathPatterns: config.gates.testPathPatterns,
  })) {
    if (!Array.isArray(values) || values.some((value) => typeof value !== "string" || value === "")) {
      push(`gates.${key} must be an array of non-empty strings`);
    }
  }
  const tierValues: Tier[] = ["T0", "T1", "T2"];
  for (const [key, values] of Object.entries({
    redEvidenceTiers: config.gates.redEvidenceTiers,
    securityReviewTiers: config.gates.securityReviewTiers,
  })) {
    if (!Array.isArray(values) || values.some((value) => !tierValues.includes(value as Tier))) {
      push(`gates.${key} must contain only T0, T1, T2`);
    }
  }
  if (config.gates.redProbeExpectedPattern !== null) {
    try {
      new RegExp(config.gates.redProbeExpectedPattern);
    } catch {
      push("gates.redProbeExpectedPattern must be a valid regular expression");
    }
  }
  return errors;
}
