import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { defaultConfig, loadConfig, sizePolicyMatchesFiles, validateConfig, CONFIG_RELATIVE_PATH } from "./config.ts";
import { EXIT } from "./loop.ts";
import { Store } from "./store.ts";
import { GitHubClient } from "./github.ts";
import { runProcess, sanitizedEnv } from "./process.ts";
import {
  ensureGitExclude,
  isGitRepository,
  remoteExists,
  revParse,
  statusPaths,
  gitTopLevel,
} from "./git.ts";
import type { BoardTask, LoopConfig, RunState } from "./types.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { parseBrief } from "./schemas.ts";
import { sanitizeLocalPaths } from "./public-rules.ts";
import { preflightTask } from "./preflight.ts";
import { validateClose } from "./close.ts";
import { collectMetrics, formatMetrics } from "./metrics.ts";
import { DEFAULT_UPGRADE_GOLDEN_PATH, validateUpgradeGolden } from "./upgrade.ts";
import {
  atomicWriteFileSync,
  atomicWriteJsonSync,
  ensureDir,
  errorMessage,
  nowIso,
  padSprint,
  readTextIfExists,
  toPosix,
} from "./util.ts";
import { runLoop } from "./loop.ts";
import { startUiServer } from "./ui-server.ts";

const OPENCODE_REQUIRED_RUN_FLAGS = [
  "--agent",
  "--format",
  "--session",
  "--model",
  "--standalone",
  "--archived",
  "--auto",
];

function nodeMajor(): number {
  return Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
}

function ignoreRuntimePath(path: string, config: LoopConfig): boolean {
  const normalized = path.replace(/\\/g, "/");
  const prefix = config.git.worktreeDir.replace(/\\/g, "/").replace(/\/+$/, "");
  return (
    normalized.startsWith(".scrum/runs/") ||
    normalized.startsWith(".scrum/locks/") ||
    normalized === ".scrum/STOP" ||
    normalized.startsWith(`${prefix}/`) ||
    normalized === ".scrum/state.json" ||
    normalized === ".scrum/board.json" ||
    normalized === ".scrum/budget.json" ||
    normalized === ".scrum/events.jsonl" ||
    normalized === ".scrum/README.md" ||
    normalized === ".scrum/loop.json" ||
    normalized.startsWith(".scrum/questions/") ||
    normalized.startsWith(".scrum/approvals/") ||
    normalized.startsWith(".scrum/reviews/")
  );
}

function openCodeRuleMatches(pattern: string, value: string): boolean {
  let out = "^";
  for (const char of pattern) {
    if (char === "*") out += ".*";
    else if (char === "?") out += ".";
    else out += char.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  }
  out += "$";
  return new RegExp(out).test(value);
}

function permissionEffect(
  rules: { action?: string; resource?: string; effect?: string }[],
  action: string,
  resource: string,
): string {
  let effect = "ask";
  for (const rule of rules) {
    if (!openCodeRuleMatches(rule.action ?? "", action)) continue;
    if (!openCodeRuleMatches(rule.resource ?? "", resource)) continue;
    effect = rule.effect ?? "ask";
  }
  return effect;
}

interface PermissionRule {
  action: string;
  resource: string;
  effect: string;
}

function parseAgentPermissions(path: string): { mode: string | null; rules: PermissionRule[] } {
  const { data } = parseFrontmatter(readFileSync(path, "utf8"));
  const mode = typeof data.mode === "string" ? data.mode : null;
  const raw = data.permissions;
  if (!Array.isArray(raw)) throw new Error("permissions must be a list");
  const rules = raw.map((entry, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(`permissions[${index}] must be an object`);
    }
    const record = entry as Record<string, unknown>;
    const action = record.action;
    const resource = record.resource;
    const effect = record.effect;
    if (typeof action !== "string" || typeof resource !== "string" || !["allow", "ask", "deny"].includes(String(effect))) {
      throw new Error(`permissions[${index}] must have string action/resource and effect allow|ask|deny`);
    }
    return { action, resource, effect: String(effect) };
  });
  return { mode, rules };
}

function orchestratorPermissionErrors(rules: PermissionRule[]): string[] {
  const errors: string[] = [];
  const expect = (action: string, resource: string, effect: string, label: string): void => {
    const actual = permissionEffect(rules, action, resource);
    if (actual !== effect) {
      errors.push(`permissions: ${label} (${action} ${resource}) must resolve to ${effect}, got ${actual}`);
    }
  };
  expect("edit", ".scrum/state.json", "allow", "ceremony state edit");
  expect("edit", ".scrum/sprints/01/sprint.md", "allow", "sprint planning edit");
  expect("edit", "docs/tasks/backlog.md", "allow", "backlog edit");
  expect("edit", ".scrum/loop.json", "deny", "runtime config edit");
  expect("edit", ".opencode/agents/scrum-worker.md", "deny", "agent config edit");
  expect("edit", ".opencode/skills/scrum-crew/SKILL.md", "deny", "skill edit");
  expect("edit", "openspec/specs/foo/spec.md", "deny", "spec edit");
  expect("shell", "node .opencode/skills/scrum-crew/runtime/src/cli.ts validate", "allow", "crew-loop command");
  expect("shell", "git status --short", "allow", "read-only git status");
  expect("shell", "git push origin main", "deny", "git push");
  expect("shell", "gh pr merge 1", "deny", "gh pr merge");
  expect("shell", "rm -rf /", "deny", "arbitrary shell");
  expect("read", "src/app.ts", "allow", "project read");
  expect("read", ".env", "deny", "env secret read");
  expect("external_directory", "/outside-workspace/*", "deny", "external directory");
  return errors;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  details: Record<string, unknown>;
}

export async function validateProject(rootInput: string, forRun = false): Promise<ValidationResult> {
  const result: ValidationResult = { ok: false, errors: [], warnings: [], details: {} };
  const errors = result.errors;
  const warnings = result.warnings;
  if (nodeMajor() < 26) errors.push(`Node >= 26 required, got ${process.versions.node}`);
  const isRepo = await isGitRepository(rootInput);
  if (!isRepo) {
    errors.push("not a git repository");
    return { ...result, ok: false };
  }
  const root = await gitTopLevel(rootInput);
  const store = new Store(root);
  if (!existsSync(store.configPath)) {
    errors.push(`${CONFIG_RELATIVE_PATH} not found; run crew-loop init`);
    return { ...result, ok: false };
  }
  let config: LoopConfig;
  try {
    config = loadConfig(root);
  } catch (error) {
    errors.push(errorMessage(error));
    return { ...result, ok: false };
  }
  const configErrors = validateConfig(config, { requireVerify: true });
  errors.push(...configErrors);
  const configValid = configErrors.length === 0;
  if (configValid && !sizePolicyMatchesFiles(root, config)) {
    errors.push("gates.sizePolicy.include matches no files in the repository; size gate would be disabled");
  }
  errors.push(...store.validateControlFiles());
  let state: ReturnType<Store["readState"]> | null = null;
  let board: ReturnType<Store["readBoard"]> | null = null;
  try {
    state = store.readState();
    board = store.readBoard();
  } catch {
    // control file errors are already collected
  }
  if (state && board) {
    errors.push(...store.validateMap(state, board));
    if (state.sprint !== null) {
      const sprintPath = store.sprintFile(state.sprint);
      if (!existsSync(sprintPath)) errors.push(`sprint file missing: .scrum/sprints/${padSprint(state.sprint)}/sprint.md`);
    }
    for (const task of board.tasks) {
      if (task.status !== "ready") continue;
      try {
        const briefPath = store.resolveBoardBrief(task);
        const source = readFileSync(briefPath, "utf8");
        const meta = parseBrief(source, { requireRole: true });
        if (meta.task !== task.id || meta.sprint !== task.sprint) {
          errors.push(`task ${task.id}: brief mismatch`);
          continue;
        }
        if (!configValid) continue;
        const preflight = preflightTask(root, task, meta, source, config);
        errors.push(...preflight.errors);
        warnings.push(...preflight.warnings);
      } catch (error) {
        errors.push(`task ${task.id}: ${errorMessage(error)}`);
      }
    }
  }
  if (existsSync(join(store.scrumDir, "STOP"))) {
    errors.push(".scrum/STOP exists; remove it before running");
  }
  const dirty = (await statusPaths(root)).filter((path) => !ignoreRuntimePath(path, config));
  if (dirty.length > 0) {
    errors.push(`working tree is not clean: ${dirty.slice(0, 10).join(", ")}${dirty.length > 10 ? " ..." : ""}`);
  }
  const skillPath = join(root, ".opencode/skills/scrum-crew/SKILL.md");
  if (!existsSync(skillPath)) errors.push(".opencode/skills/scrum-crew/SKILL.md not found");
  const agents = [
    config.agent.opencode.workerAgent,
    config.agent.opencode.reviewerAgent,
    config.agent.opencode.securityReviewerAgent,
  ];
  for (const agent of agents) {
    if (!existsSync(join(root, ".opencode/agents", `${agent}.md`))) {
      errors.push(`agent file not found: .opencode/agents/${agent}.md`);
    }
  }
  const orchestratorPath = join(root, ".opencode/agents/scrum-orchestrator.md");
  if (config.agent.adapter === "opencode" && !existsSync(orchestratorPath)) {
    errors.push("agent file not found: .opencode/agents/scrum-orchestrator.md");
  }
  if (existsSync(orchestratorPath)) {
    try {
      const { mode, rules } = parseAgentPermissions(orchestratorPath);
      if (!["primary", "all"].includes(mode ?? "")) {
        errors.push("scrum-orchestrator: mode must be primary or all");
      }
      for (const error of orchestratorPermissionErrors(rules)) {
        errors.push(`scrum-orchestrator: ${error}`);
      }
    } catch (error) {
      errors.push(`scrum-orchestrator: invalid agent file: ${errorMessage(error)}`);
    }
  }
  if (config.git.remote) {
    if (!(await remoteExists(root, config.git.remote))) {
      errors.push(`git remote not found: ${config.git.remote}`);
    } else if (!(await revParse(root, `${config.git.remote}/${config.git.baseBranch}`))) {
      errors.push(`base ref not found: ${config.git.remote}/${config.git.baseBranch} (fetch the repository first)`);
    }
  } else if (!(await revParse(root, config.git.baseBranch))) {
    errors.push(`base branch not found: ${config.git.baseBranch}`);
  }
  if (config.agent.adapter === "opencode") {
    const opencode = config.agent.opencode;
    const version = await runProcess({
      command: opencode.binary,
      args: ["--version"],
      cwd: root,
      env: sanitizedEnv(),
      timeoutMs: 15_000,
    });
    if (version.exitCode !== 0) {
      errors.push(`opencode binary is not runnable: ${opencode.binary}`);
    } else {
      const help = await runProcess({
        command: opencode.binary,
        args: ["run", "--help"],
        cwd: root,
        env: sanitizedEnv(),
        timeoutMs: 15_000,
      });
      const helpText = `${help.stdout}\n${help.stderr}`;
      for (const flag of OPENCODE_REQUIRED_RUN_FLAGS) {
        if (!helpText.includes(flag)) errors.push(`opencode run does not support ${flag}`);
      }
      const debug = await runProcess({
        command: opencode.binary,
        args: ["debug", "agents"],
        cwd: root,
        env: sanitizedEnv(),
        timeoutMs: 30_000,
      });
      if (debug.exitCode !== 0) {
        errors.push("opencode debug agents failed");
      } else {
        try {
          const loaded = JSON.parse(debug.stdout) as {
            id?: string;
            mode?: string;
            permissions?: { action?: string; resource?: string; effect?: string }[];
          }[];
          for (const agent of agents) {
            const found = loaded.find((entry) => entry.id === agent);
            if (!found) {
              errors.push(`opencode agent is not loaded: ${agent}`);
              continue;
            }
            if (!["primary", "all"].includes(found.mode ?? "")) {
              errors.push(`opencode agent ${agent} has mode ${found.mode ?? "unknown"}; primary or all is required for run --agent`);
            }
            const rules = found.permissions ?? [];
            if (permissionEffect(rules, "edit", ".scrum/state.json") !== "deny") {
              errors.push(`agent ${agent}: edit .scrum/state.json must resolve to deny`);
            }
            if (permissionEffect(rules, "external_directory", "/outside-workspace/*") !== "deny") {
              errors.push(`agent ${agent}: external_directory must resolve to deny`);
            }
            if (permissionEffect(rules, "question", "*") !== "deny") {
              errors.push(`agent ${agent}: question action must resolve to deny`);
            }
            if (permissionEffect(rules, "subagent", "*") !== "deny") {
              errors.push(`agent ${agent}: subagent action must resolve to deny`);
            }
            if (agent === opencode.workerAgent) {
              if (permissionEffect(rules, "shell", "git push origin main") !== "deny") {
                errors.push(`agent ${agent}: shell git push must resolve to deny`);
              }
              if (permissionEffect(rules, "shell", "gh pr merge 1") !== "deny") {
                errors.push(`agent ${agent}: shell gh pr merge must resolve to deny`);
              }
            } else {
              if (permissionEffect(rules, "edit", ".scrum/reviews/99-test-r1.md") !== "allow") {
                errors.push(`agent ${agent}: edit .scrum/reviews/** must resolve to allow`);
              }
              if (permissionEffect(rules, "edit", "src/file.ts") !== "deny") {
                errors.push(`agent ${agent}: edit outside reviews must resolve to deny`);
              }
              if (permissionEffect(rules, "shell", "rm -rf /") !== "deny") {
                errors.push(`agent ${agent}: arbitrary shell must resolve to deny`);
              }
            }
          }
          const orchestrator = loaded.find((entry) => entry.id === "scrum-orchestrator");
          if (!orchestrator) {
            errors.push("opencode agent is not loaded: scrum-orchestrator");
          } else {
            if (!["primary", "all"].includes(orchestrator.mode ?? "")) {
              errors.push(`agent scrum-orchestrator has mode ${orchestrator.mode ?? "unknown"}; primary or all is required`);
            }
            const orchestratorRules: PermissionRule[] = (orchestrator.permissions ?? []).map((rule) => ({
              action: rule.action ?? "",
              resource: rule.resource ?? "",
              effect: rule.effect ?? "",
            }));
            for (const error of orchestratorPermissionErrors(orchestratorRules)) {
              errors.push(`agent scrum-orchestrator: ${error}`);
            }
          }
        } catch (error) {
          errors.push(`cannot parse opencode debug agents output: ${errorMessage(error)}`);
        }
      }
    }
  }
  const openspecNeeded = config.openspec.enabled === true ||
    (config.openspec.enabled === "auto" && existsSync(join(root, "openspec")));
  if (openspecNeeded) {
    const version = await runProcess({
      command: config.openspec.binary,
      args: ["--version"],
      cwd: root,
      env: sanitizedEnv(),
      timeoutMs: 15_000,
    });
    if (version.exitCode !== 0) {
      errors.push(`openspec binary is not runnable: ${config.openspec.binary}`);
    } else {
      const match = /(\d+)\.(\d+)/.exec(version.stdout);
      if (!match || Number(match[1]) < 2 || (Number(match[1]) === 2 && Number(match[2]) < 2)) {
        errors.push(`openspec >= 2.2 required, got ${version.stdout.trim()}`);
      }
    }
  }
  if (config.github.enabled) {
    const gh = new GitHubClient(config.github.binary, root);
    const auth = await gh.authStatus();
    if (!auth.ok) {
      errors.push(`gh auth status failed: ${auth.detail || "not authenticated"}`);
    } else {
      let labelOk = false;
      try {
        labelOk = await gh.labelExists(config.github.reviewedLabel);
      } catch (error) {
        errors.push(errorMessage(error));
      }
      if (!labelOk) {
        errors.push(`GitHub label not found: ${config.github.reviewedLabel}`);
      }
    }
  }
  if (forRun && config.agent.adapter === "opencode" && config.commands.verify === null) {
    errors.push("commands.verify must be configured");
  }
  result.details = {
    root,
    node: process.versions.node,
    adapter: config.agent.adapter,
    github: config.github.enabled,
    openspec: openspecNeeded,
    clean: dirty.length === 0,
    warnings,
  };
  result.ok = errors.length === 0;
  return result;
}

export function printValidation(result: ValidationResult): void {
  if (result.ok) {
    console.log("crew-loop validate: OK");
    console.log(`  root: ${String(result.details.root)}`);
    console.log(`  node: ${String(result.details.node)}`);
    console.log(`  adapter: ${String(result.details.adapter)}`);
    console.log(`  github: ${result.details.github ? "enabled" : "local"}`);
    console.log(`  openspec: ${result.details.openspec ? "enabled" : "not used"}`);
    for (const warning of result.warnings) console.log(`  warning: ${warning}`);
    return;
  }
  console.error("crew-loop validate: FAILED");
  for (const error of result.errors) console.error(`  - ${error}`);
  for (const warning of result.warnings) console.error(`  warning: ${warning}`);
}

export async function commandInit(cwd: string, force: boolean): Promise<number> {
  const root = (await isGitRepository(cwd)) ? await gitTopLevel(cwd) : resolve(cwd);
  const store = new Store(root);
  ensureDir(store.scrumDir);
  const created: string[] = [];
  if (existsSync(store.configPath) && !force) {
    console.log(`skip (exists): ${CONFIG_RELATIVE_PATH} (use --force to overwrite)`);
  } else {
    atomicWriteJsonSync(store.configPath, defaultConfig());
    created.push(CONFIG_RELATIVE_PATH);
  }
  created.push(...store.initControlFiles());
  if (await isGitRepository(root)) {
    await ensureGitExclude(root, [".scrum/runs/", ".scrum/locks/", ".worktrees/", ".scrum/STOP"]);
  }
  console.log("crew-loop init: OK");
  for (const file of created) console.log(`  created: ${file}`);
  console.log(`  node: ${process.versions.node}`);
  console.log(`  git: ${(await isGitRepository(root)) ? "yes" : "no"}`);
  const checks: [string, string[]][] = [
    ["opencode", ["--version"]],
    ["openspec", ["--version"]],
    ["gh", ["--version"]],
  ];
  for (const [binary, args] of checks) {
    const result = await runProcess({ command: binary, args, cwd: root, env: sanitizedEnv(), timeoutMs: 10_000 });
    console.log(`  ${binary}: ${result.exitCode === 0 ? "available" : "not available"}`);
  }
  console.log("  next: edit .scrum/loop.json, then run crew-loop validate");
  return EXIT.OK;
}

export async function commandValidate(cwd: string): Promise<number> {
  const result = await validateProject(cwd);
  printValidation(result);
  return result.ok ? EXIT.OK : EXIT.VALIDATION;
}

function candidateTasks(root: string, sprint: number, requestedTask: string | undefined, config: LoopConfig): {
  tasks: BoardTask[];
  errors: string[];
  warnings: string[];
} {
  const store = new Store(root);
  const state = store.readState();
  const board = store.readBoard();
  const errors: string[] = [];
  const warnings: string[] = [];
  if (state.active_run) errors.push(`active run exists: ${state.active_run}`);
  const candidates = board.tasks.filter((task) => task.sprint === sprint && task.status === "ready");
  const filtered = requestedTask ? candidates.filter((task) => task.id === requestedTask) : candidates;
  if (requestedTask && filtered.length === 0) errors.push(`task ${requestedTask} is not ready in sprint ${sprint}`);
  const selected: BoardTask[] = [];
  for (const task of filtered) {
    const missingDeps = (task.depends_on ?? []).filter((dep) => {
      const depTask = board.tasks.find((entry) => entry.id === dep);
      return !depTask || depTask.status !== "done";
    });
    if (missingDeps.length > 0) {
      if (requestedTask) errors.push(`task ${task.id} depends on unfinished tasks: ${missingDeps.join(", ")}`);
      continue;
    }
    try {
      const briefPath = store.resolveBoardBrief(task);
      const source = readFileSync(briefPath, "utf8");
      const meta = parseBrief(source, { requireRole: true });
      if (meta.task !== task.id || meta.sprint !== sprint) {
        errors.push(`brief mismatch for task ${task.id}`);
        continue;
      }
      const preflight = preflightTask(root, task, meta, source, config);
      errors.push(...preflight.errors);
      warnings.push(...preflight.warnings);
    } catch (error) {
      errors.push(`task ${task.id}: ${errorMessage(error)}`);
      continue;
    }
    selected.push(task);
  }
  return { tasks: selected, errors, warnings };
}

export async function commandRun(
  cwd: string,
  options: { sprint: number; taskId?: string; maxTasks?: number; dryRun?: boolean },
): Promise<number> {
  const validation = await validateProject(cwd);
  if (!validation.ok) {
    printValidation(validation);
    return EXIT.VALIDATION;
  }
  const root = String(validation.details.root);
  const config = loadConfig(root);
  const stateBeforeRun = new Store(root).readState();
  if (stateBeforeRun.phase === "INIT") {
    console.error("crew-loop run: Init is not closed (state.phase=INIT)");
    return EXIT.VALIDATION;
  }
  if (!existsSync(new Store(root).sprintFile(options.sprint))) {
    console.error(`crew-loop run: sprint file missing: .scrum/sprints/${padSprint(options.sprint)}/sprint.md`);
    return EXIT.VALIDATION;
  }
  if (options.dryRun) {
    const plan = candidateTasks(root, options.sprint, options.taskId, config);
    if (plan.errors.length > 0) {
      console.error("crew-loop run --dry-run: FAILED");
      for (const error of plan.errors) console.error(`  - ${error}`);
      for (const warning of plan.warnings) console.error(`  warning: ${warning}`);
      return EXIT.VALIDATION;
    }
    const limit = options.maxTasks ?? plan.tasks.length;
    const tasks = plan.tasks.slice(0, limit);
    console.log("crew-loop run --dry-run");
    console.log(`  sprint: ${padSprint(options.sprint)}`);
    console.log(`  adapter: ${config.agent.adapter}`);
    console.log(`  github: ${config.github.enabled ? "enabled" : "local"}`);
    console.log(`  plan: ${tasks.length} task(s)`);
    for (const task of tasks) {
      const brief = parseBrief(readFileSync(new Store(root).resolveBoardBrief(task), "utf8"), { requireRole: true });
      console.log(`  - ${task.id}: ${task.title}`);
      console.log(`      tier: ${brief.tier}; branch: ${config.git.branchPrefix}${task.id}-${brief.slug}; worktree: ${config.git.worktreeDir}/${task.id}-${brief.slug}`);
      console.log(`      verify: ${brief.tier === "T0" ? config.commands.verifyT0 ?? config.commands.verify : config.commands.verify}`);
      if (config.gates.redEvidenceTiers.includes(brief.tier)) console.log(`      red probe: ${config.commands.redProbe ?? "(missing)"}`);
    }
    for (const warning of plan.warnings) console.log(`  warning: ${warning}`);
    console.log("  no changes were made");
    return EXIT.OK;
  }
  try {
    return await runLoop(root, config, options);
  } catch (error) {
    if (error instanceof Error && error.name === "LockError") {
      console.error(`crew-loop run: ${error.message}`);
      return EXIT.LOCKED;
    }
    console.error(`crew-loop run: ${errorMessage(error)}`);
    return EXIT.ERROR;
  }
}

export async function commandResume(cwd: string, runId?: string): Promise<number> {
  const validation = await validateProject(cwd);
  if (!validation.ok) {
    // Active runs legitimately modify runtime control files; schema and map checks still apply.
    const blocking = validation.errors.filter((error) => !error.startsWith("working tree is not clean"));
    if (blocking.length > 0) {
      printValidation(validation);
      return EXIT.VALIDATION;
    }
  }
  const root = String(validation.details.root ?? (await gitTopLevel(cwd)));
  const store = new Store(root);
  const state = store.readState();
  const id = runId ?? state.active_run ?? store.latestRunId();
  if (!id) {
    console.error("crew-loop resume: no run found");
    return EXIT.VALIDATION;
  }
  let run: RunState;
  try {
    run = store.readRunState(id);
  } catch (error) {
    console.error(`crew-loop resume: ${errorMessage(error)}`);
    return EXIT.VALIDATION;
  }
  if (["finished", "failed", "escalated"].includes(run.status)) {
    console.error(`crew-loop resume: run ${id} is ${run.status}`);
    return EXIT.PAUSED;
  }
  if (run.pause?.reason === "question" && !run.resumeAfterQuestion) {
    console.error(`crew-loop resume: run ${id} waits for answer to question ${run.pause.questionId}`);
    return EXIT.PAUSED;
  }
  const config = loadConfig(root);
  try {
    return await runLoop(root, config, {
      sprint: run.sprint,
      resumeRunId: id,
      resumeReason: run.pause?.reason ?? "manual",
      resumeSource: "resume",
    });
  } catch (error) {
    if (error instanceof Error && error.name === "LockError") {
      console.error(`crew-loop resume: ${error.message}`);
      return EXIT.LOCKED;
    }
    console.error(`crew-loop resume: ${errorMessage(error)}`);
    return EXIT.ERROR;
  }
}

export async function commandClose(cwd: string, sprint: number, dryRun: boolean): Promise<number> {
  const root = (await isGitRepository(cwd)) ? await gitTopLevel(cwd) : resolve(cwd);
  const result = validateClose(root, sprint);
  const label = `crew-loop close --sprint ${padSprint(sprint)}${dryRun ? " --dry-run" : ""}`;
  if (!result.ok) {
    console.error(`${label}: FAILED`);
    for (const error of result.errors) console.error(`  - ${error}`);
    for (const warning of result.warnings) console.error(`  warning: ${warning}`);
    return EXIT.VALIDATION;
  }
  console.log(`${label}: close check: OK`);
  console.log(`  tasks done: ${result.doneCount}`);
  for (const warning of result.warnings) console.log(`  warning: ${warning}`);
  console.log(result.traceMarkdown);
  console.log("  no files were changed");
  return EXIT.OK;
}

export async function commandCheckUpgrade(cwd: string, goldenPath?: string): Promise<number> {
  const root = (await isGitRepository(cwd)) ? await gitTopLevel(cwd) : resolve(cwd);
  const path = goldenPath ?? DEFAULT_UPGRADE_GOLDEN_PATH;
  const result = validateUpgradeGolden(root, path);
  if (!result.ok) {
    console.error("crew-loop check-upgrade: FAILED");
    for (const error of result.errors) console.error(`  - ${error}`);
    return EXIT.VALIDATION;
  }
  console.log("crew-loop check-upgrade: OK");
  console.log(`  golden: ${path}`);
  console.log(`  checked: ${result.checked}`);
  return EXIT.OK;
}


export async function commandMetrics(cwd: string, sprint: number, json: boolean): Promise<number> {
  const root = (await isGitRepository(cwd)) ? await gitTopLevel(cwd) : resolve(cwd);
  const store = new Store(root);
  const metrics = collectMetrics(store, sprint);
  if (json) console.log(JSON.stringify(metrics, null, 2));
  else console.log(formatMetrics(metrics));
  return EXIT.OK;
}

export async function commandStatus(cwd: string, json: boolean): Promise<number> {
  const root = (await isGitRepository(cwd)) ? await gitTopLevel(cwd) : resolve(cwd);
  const store = new Store(root);
  let state;
  let board;
  try {
    state = store.readState();
    board = store.readBoard();
  } catch (error) {
    console.error(`crew-loop status: ${errorMessage(error)}`);
    return EXIT.ERROR;
  }
  const runs = store.listRunIds().map((id) => {
    try {
      return store.readRunState(id);
    } catch {
      return null;
    }
  }).filter((run): run is RunState => run !== null);
  const active = runs.find((run) => run.id === (state.active_run ?? store.latestRunId())) ?? null;
  if (json) {
    console.log(JSON.stringify({ state, active_run: active, runs, tasks: board.tasks }, null, 2));
    return EXIT.OK;
  }
  console.log("crew-loop status");
  console.log(`  phase: ${state.phase}`);
  console.log(`  sprint: ${state.sprint ?? "—"}`);
  console.log(`  active run: ${state.active_run ?? "—"}`);
  console.log(`  lock: ${store.isLockLive() ? "live" : "free"}`);
  if (active) {
    console.log(`  run: ${active.id} (${active.status})`);
    if (active.taskId) console.log(`  task: ${active.taskId} phase ${active.phase ?? "—"} attempt ${active.attempt} review ${active.reviewRound}`);
    if (active.pause) console.log(`  pause: ${active.pause.reason}${active.pause.questionId ? ` (question ${active.pause.questionId})` : ""}`);
    if (active.usage.tokens !== null || active.usage.costUsd !== null) {
      console.log(`  usage: tokens=${active.usage.tokens ?? "null"} cost=${active.usage.costUsd ?? "null"}`);
    }
    if (active.lastError) console.log(`  last error: ${active.lastError}`);
  }
  const taskSummary = board.tasks.map((task) => `${task.id}:${task.status}`).join(", ");
  console.log(`  tasks: ${taskSummary || "—"}`);
  return EXIT.OK;
}

export async function commandStop(cwd: string, reason: string): Promise<number> {
  const root = (await isGitRepository(cwd)) ? await gitTopLevel(cwd) : resolve(cwd);
  const store = new Store(root);
  let state;
  try {
    state = store.readState();
  } catch (error) {
    console.error(`crew-loop stop: ${errorMessage(error)}`);
    return EXIT.ERROR;
  }
  const id = state.active_run ?? store.readLockRunId() ?? store.latestRunId();
  if (!id) {
    console.log("crew-loop stop: no active run");
    return EXIT.OK;
  }
  let run: RunState;
  try {
    run = store.readRunState(id);
  } catch (error) {
    console.error(`crew-loop stop: ${errorMessage(error)}`);
    return EXIT.ERROR;
  }
  if (["finished", "failed", "escalated", "stopped"].includes(run.status)) {
    console.log(`crew-loop stop: run ${id} is already ${run.status}`);
    return EXIT.OK;
  }
  const requestPath = join(store.runDir(id), "stop.request");
  atomicWriteFileSync(requestPath, `${reason}\n`);
  store.appendEvent({ run: id, task: run.taskId, type: "stop_requested", data: { source: "stop-command", reason } });
  console.log(`crew-loop stop: soft stop requested for ${id} (after current step)`);
  return EXIT.OK;
}

export async function commandAnswer(cwd: string, questionId: string, text: string): Promise<number> {
  const root = (await isGitRepository(cwd)) ? await gitTopLevel(cwd) : resolve(cwd);
  const store = new Store(root);
  let state;
  try {
    state = store.readState();
  } catch (error) {
    console.error(`crew-loop answer: ${errorMessage(error)}`);
    return EXIT.ERROR;
  }
  const id = state.active_run ?? store.latestRunId();
  if (!id) {
    console.error("crew-loop answer: no active run");
    return EXIT.PAUSED;
  }
  const run = store.readRunState(id);
  const requestedId = questionId.replace(/^0+(?=\d)/, "");
  const pauseId = run.pause?.questionId ?? "";
  if (run.pause?.reason !== "question" || pauseId.replace(/^0+(?=\d)/, "") !== requestedId) {
    console.error(`crew-loop answer: run ${id} is not waiting for question ${questionId}`);
    return EXIT.PAUSED;
  }
  const canonicalId = pauseId;
  const file = store.questionPath(canonicalId);
  if (!existsSync(file)) {
    console.error(`crew-loop answer: question file not found: ${toPosix(file)}`);
    return EXIT.VALIDATION;
  }
  const safeText = sanitizeLocalPaths(text, [root, tmpdir()]);
  const current = readFileSync(file, "utf8");
  const marker = "<!-- crew-loop:answer -->";
  const updated = current.includes(marker)
    ? current.replace(marker, `${marker}\n\n${safeText}\n`)
    : `${current}\n\n## Ответ\n\n${safeText}\n`;
  atomicWriteFileSync(file, updated);
  run.pendingAnswer = { id: canonicalId, answered: true, answer: safeText };
  run.resumeAfterQuestion = true;
  store.writeRunState(run);
  store.appendEvent({ run: id, task: run.taskId, type: "question_answered", data: { questionId: canonicalId, artifact: `.scrum/questions/${canonicalId}.md` } });
  console.log(`crew-loop answer: recorded answer for question ${canonicalId}; resuming ${id}`);
  try {
    return await runLoop(root, loadConfig(root), {
      sprint: run.sprint,
      resumeRunId: id,
      resumeReason: "question",
      resumeSource: "answer",
    });
  } catch (error) {
    if (error instanceof Error && error.name === "LockError") return EXIT.LOCKED;
    console.error(`crew-loop answer: ${errorMessage(error)}`);
    return EXIT.ERROR;
  }
}

export async function commandApprove(cwd: string, taskId: string, reason?: string): Promise<number> {
  const root = (await isGitRepository(cwd)) ? await gitTopLevel(cwd) : resolve(cwd);
  const store = new Store(root);
  let state;
  let board;
  try {
    state = store.readState();
    board = store.readBoard();
  } catch (error) {
    console.error(`crew-loop approve: ${errorMessage(error)}`);
    return EXIT.ERROR;
  }
  const task = board.tasks.find((entry) => entry.id === taskId);
  if (!task) {
    console.error(`crew-loop approve: task ${taskId} not found in board.json`);
    return EXIT.VALIDATION;
  }
  let gates: string[] = [];
  try {
    const meta = store.loadBrief(task, task.sprint);
    gates = meta.human_gates;
  } catch (error) {
    console.error(`crew-loop approve: ${errorMessage(error)}`);
    return EXIT.VALIDATION;
  }
  const safeReason = reason === undefined ? null : sanitizeLocalPaths(reason, [root, tmpdir()]);
  const approval = {
    task: taskId,
    gates,
    approvedAt: nowIso(),
    approvedBy: process.env.USER ?? process.env.USERNAME ?? "local-user",
    reason: safeReason,
  };
  atomicWriteJsonSync(store.approvalPath(taskId), approval);
  store.appendEvent({ run: state.active_run ?? store.latestRunId(), task: taskId, type: "human_gate_approved", data: { gates, reason: safeReason } });
  const id = state.active_run ?? store.latestRunId();
  if (id) {
    let run: RunState | null = null;
    try {
      run = store.readRunState(id);
    } catch {
      run = null;
    }
    if (run && run.status === "paused" && run.pause?.reason === "human_gate" && run.pause.taskId === taskId) {
      run.pause = null;
      store.writeRunState(run);
      console.log(`crew-loop approve: gates approved for ${taskId}; resuming ${id}`);
      try {
        return await runLoop(root, loadConfig(root), {
          sprint: run.sprint,
          resumeRunId: id,
          resumeReason: "human_gate",
          resumeSource: "approve",
        });
      } catch (error) {
        if (error instanceof Error && error.name === "LockError") return EXIT.LOCKED;
        console.error(`crew-loop approve: ${errorMessage(error)}`);
        return EXIT.ERROR;
      }
    }
  }
  console.log(`crew-loop approve: gates approved for ${taskId}${gates.length > 0 ? `: ${gates.join(", ")}` : ""}`);
  return EXIT.OK;
}

function openBrowser(url: string): void {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => {
      // headless or missing launcher: the printed URL is enough
    });
    child.unref();
  } catch {
    // headless or missing launcher: the printed URL is enough
  }
}

export async function commandUi(cwd: string, options: { port: number; open: boolean }): Promise<number> {
  const root = (await isGitRepository(cwd)) ? await gitTopLevel(cwd) : resolve(cwd);
  let server;
  try {
    server = await startUiServer({ root, port: options.port });
  } catch (error) {
    console.error(`crew-loop ui: cannot start on 127.0.0.1:${options.port}: ${errorMessage(error)}`);
    return EXIT.ERROR;
  }
  console.log(`Scrum Crew Office: ${server.url}`);
  console.log("Press Ctrl+C to stop.");
  if (options.open) openBrowser(server.url);
  return new Promise<number>((resolvePromise) => {
    let closing = false;
    const shutdown = (): void => {
      if (closing) return;
      closing = true;
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      void server.close().then(
        () => resolvePromise(EXIT.OK),
        () => resolvePromise(EXIT.ERROR),
      );
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}
