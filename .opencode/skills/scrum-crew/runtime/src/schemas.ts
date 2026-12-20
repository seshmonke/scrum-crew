import { readFileSync } from "node:fs";
import type {
  BoardFile,
  BoardTask,
  BriefMeta,
  BudgetFile,
  ReviewFinding,
  ReviewMeta,
  StateFile,
  Tier,
} from "./types.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { isKnownRole, ROLE_SLUGS } from "./roles.ts";
import { isSafeId } from "./util.ts";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

export function validateStateValue(value: unknown): string[] {
  const errors: string[] = [];
  if (!isObject(value)) return ["state.json: must be an object"];
  if (value.schema !== 1) errors.push("state.json: schema must be 1");
  if (!isString(value.phase) || value.phase.trim() === "") errors.push("state.json: phase must be a string");
  if (value.sprint !== null && !(Number.isInteger(value.sprint) && (value.sprint as number) > 0)) {
    errors.push("state.json: sprint must be a positive integer or null");
  }
  if (!Number.isInteger(value.cycle) || (value.cycle as number) < 0) {
    errors.push("state.json: cycle must be a non-negative integer");
  }
  if (!isString(value.updated_at)) errors.push("state.json: updated_at must be a string");
  if (typeof value.stop !== "boolean") errors.push("state.json: stop must be boolean");
  if (
    value.human_gate !== null &&
    !isString(value.human_gate) &&
    !(Array.isArray(value.human_gate) && value.human_gate.every(isString))
  ) {
    errors.push("state.json: human_gate must be null, string or string[]");
  }
  if (!isString(value.notes)) errors.push("state.json: notes must be a string");
  for (const key of ["active_run", "last_run"]) {
    if (value[key] !== undefined && value[key] !== null) {
      if (!isString(value[key])) errors.push(`state.json: ${key} must be a string or null`);
      else if (!isSafeId(value[key])) errors.push(`state.json: ${key} must be a safe identifier`);
    }
  }
  return errors;
}

export function validateBoardValue(value: unknown): string[] {
  const errors: string[] = [];
  if (!isObject(value)) return ["board.json: must be an object"];
  if (value.schema !== 1) errors.push("board.json: schema must be 1");
  if (!isString(value.updated_at)) errors.push("board.json: updated_at must be a string");
  if (!Array.isArray(value.tasks)) {
    errors.push("board.json: tasks must be an array");
    return errors;
  }
  const seen = new Set<string>();
  value.tasks.forEach((task, index) => {
    const prefix = `board.json: tasks[${index}]`;
    if (!isObject(task)) {
      errors.push(`${prefix} must be an object`);
      return;
    }
    if (!isString(task.id) || task.id.trim() === "") errors.push(`${prefix}.id must be a non-empty string`);
    else if (!isSafeId(task.id)) errors.push(`${prefix}.id must be a safe identifier`);
    if (isString(task.id)) {
      if (seen.has(task.id)) errors.push(`${prefix}.id duplicates ${task.id}`);
      seen.add(task.id);
    }
    if (!isString(task.title)) errors.push(`${prefix}.title must be a string`);
    if (!isString(task.status)) errors.push(`${prefix}.status must be a string`);
    if (!Number.isInteger(task.sprint) || (task.sprint as number) <= 0) {
      errors.push(`${prefix}.sprint must be a positive integer`);
    }
    if (!isString(task.brief)) errors.push(`${prefix}.brief must be a string`);
    else if (
      task.brief.trim() === "" ||
      task.brief.includes("\\") ||
      task.brief.includes("\0") ||
      task.brief.startsWith("/") ||
      /^[A-Za-z]:/.test(task.brief) ||
      task.brief.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
    ) {
      errors.push(`${prefix}.brief must be a safe relative path`);
    }
    if (
      task.depends_on !== undefined &&
      !(Array.isArray(task.depends_on) && task.depends_on.every((entry) => isString(entry) && isSafeId(entry)))
    ) {
      errors.push(`${prefix}.depends_on must be an array of safe task ids`);
    }
    if (
      task.pr !== undefined &&
      task.pr !== null &&
      !(Number.isInteger(task.pr) && (task.pr as number) > 0)
    ) {
      errors.push(`${prefix}.pr must be a positive integer or null`);
    }
  });
  return errors;
}

export function validateBudgetValue(value: unknown): string[] {
  const errors: string[] = [];
  if (!isObject(value)) return ["budget.json: must be an object"];
  if (value.schema !== 1) errors.push("budget.json: schema must be 1");
  for (const key of ["sprint_limit_usd", "sprint_limit_tokens"]) {
    if (value[key] !== null && !(typeof value[key] === "number" && Number.isFinite(value[key] as number))) {
      errors.push(`budget.json: ${key} must be number or null`);
    }
  }
  if (!(typeof value.spent_usd === "number" && Number.isFinite(value.spent_usd) && value.spent_usd >= 0)) {
    errors.push("budget.json: spent_usd must be a non-negative number");
  }
  if (!(typeof value.spent_tokens === "number" && Number.isFinite(value.spent_tokens) && value.spent_tokens >= 0)) {
    errors.push("budget.json: spent_tokens must be a non-negative number");
  }
  if (!isObject(value.by_role)) errors.push("budget.json: by_role must be an object");
  if (!isObject(value.policy)) {
    errors.push("budget.json: policy must be an object");
  } else {
    for (const key of ["soft_stop_at", "finish_only_at", "hard_stop_at"]) {
      if (typeof value.policy[key] !== "number") errors.push(`budget.json: policy.${key} must be a number`);
    }
  }
  return errors;
}

export function validateRunValue(value: unknown): string[] {
  const errors: string[] = [];
  if (!isObject(value)) return ["run.json: must be an object"];
  if (value.schema !== 1) errors.push("run.json: schema must be 1");
  if (!isString(value.id) || !isSafeId(value.id)) errors.push("run.json: id must be a safe identifier");
  if (!Number.isInteger(value.sprint) || (value.sprint as number) <= 0) {
    errors.push("run.json: sprint must be a positive integer");
  }
  if (!["running", "paused", "escalated", "stopped", "finished", "failed"].includes(String(value.status))) {
    errors.push("run.json: status is invalid");
  }
  for (const key of ["createdAt", "updatedAt", "baseRef", "configHash"]) {
    if (!isString(value[key]) || value[key] === "") errors.push(`run.json: ${key} must be a non-empty string`);
  }
  if (value.baseSha !== null && !isString(value.baseSha)) errors.push("run.json: baseSha must be a string or null");
  if (value.taskId !== null && (!isString(value.taskId) || !isSafeId(value.taskId))) {
    errors.push("run.json: taskId must be a safe identifier or null");
  }
  if (
    value.phase !== null &&
    !["PREPARING", "WORKING", "VERIFYING", "REVIEWING", "FIXING", "MERGING"].includes(String(value.phase))
  ) {
    errors.push("run.json: phase is invalid");
  }
  for (const key of ["attempt", "reviewRound", "ciRedCycles"]) {
    if (!Number.isInteger(value[key]) || (value[key] as number) < 0) {
      errors.push(`run.json: ${key} must be a non-negative integer`);
    }
  }
  for (const key of ["workerSession", "reviewerSession", "securitySession", "branch", "worktree"]) {
    if (value[key] !== null && !isString(value[key])) errors.push(`run.json: ${key} must be a string or null`);
  }
  if (value.currentStep !== null) {
    if (!isObject(value.currentStep)) errors.push("run.json: currentStep must be an object or null");
    else {
      for (const key of ["name", "key", "startedAt"]) {
        if (!isString(value.currentStep[key])) errors.push(`run.json: currentStep.${key} must be a string`);
      }
    }
  }
  if (value.pause !== null) {
    if (!isObject(value.pause) || !isString(value.pause.reason)) errors.push("run.json: pause must be an object with reason");
    else if (value.pause.taskId !== undefined && (!isString(value.pause.taskId) || !isSafeId(value.pause.taskId))) {
      errors.push("run.json: pause.taskId must be a safe identifier");
    } else if (
      value.pause.questionId !== undefined &&
      (!isString(value.pause.questionId) || !isSafeId(value.pause.questionId))
    ) {
      errors.push("run.json: pause.questionId must be a safe identifier");
    }
  }
  if (!isObject(value.usage)) {
    errors.push("run.json: usage must be an object");
  } else {
    for (const key of ["tokens", "costUsd", "taskTokens", "taskCostUsd"]) {
      if (value.usage[key] !== null && !(typeof value.usage[key] === "number" && Number.isFinite(value.usage[key] as number))) {
        errors.push(`run.json: usage.${key} must be number or null`);
      }
    }
    if (!isObject(value.usage.byTask)) errors.push("run.json: usage.byTask must be an object");
    if (value.usage.byRole !== undefined && !isObject(value.usage.byRole)) {
      errors.push("run.json: usage.byRole must be an object");
    }
    if (value.usage.sessions !== undefined) {
      if (!isObject(value.usage.sessions)) errors.push("run.json: usage.sessions must be an object");
      else {
        for (const [sessionId, entry] of Object.entries(value.usage.sessions)) {
          if (sessionId.trim() === "" || !isObject(entry)) {
            errors.push("run.json: usage.sessions entries must be objects keyed by session id");
            continue;
          }
          for (const key of ["tokens", "costUsd"]) {
            if (entry[key] !== null && !(typeof entry[key] === "number" && Number.isFinite(entry[key] as number))) {
              errors.push(`run.json: usage.sessions.${sessionId}.${key} must be number or null`);
            }
          }
        }
      }
    }
    if (typeof value.usage.usageMissing !== "boolean") errors.push("run.json: usage.usageMissing must be boolean");
  }
  if (!Array.isArray(value.processedTasks) || !value.processedTasks.every((entry) => isString(entry) && isSafeId(entry))) {
    errors.push("run.json: processedTasks must be an array of safe task ids");
  }
  for (const key of ["stopReason", "lastError"]) {
    if (value[key] !== null && !isString(value[key])) errors.push(`run.json: ${key} must be a string or null`);
  }
  if (value.pendingAnswer !== null && !isObject(value.pendingAnswer)) {
    errors.push("run.json: pendingAnswer must be an object or null");
  } else if (isObject(value.pendingAnswer) && (!isString(value.pendingAnswer.id) || !isSafeId(value.pendingAnswer.id))) {
    errors.push("run.json: pendingAnswer.id must be a safe identifier");
  }
  if (typeof value.resumeAfterQuestion !== "boolean") errors.push("run.json: resumeAfterQuestion must be boolean");
  if (value.maxTasks !== null && (!Number.isInteger(value.maxTasks) || (value.maxTasks as number) < 0)) {
    errors.push("run.json: maxTasks must be a non-negative integer or null");
  }
  if (value.taskStartedAt !== null && !isString(value.taskStartedAt)) {
    errors.push("run.json: taskStartedAt must be a string or null");
  }
  if (value.taskActiveMs !== undefined && (typeof value.taskActiveMs !== "number" || !Number.isFinite(value.taskActiveMs) || value.taskActiveMs < 0)) {
    errors.push("run.json: taskActiveMs must be a non-negative number");
  }
  if (value.taskActiveSince !== undefined && value.taskActiveSince !== null && !isString(value.taskActiveSince)) {
    errors.push("run.json: taskActiveSince must be a string or null");
  }
  if (value.extensions !== undefined) {
    if (!isObject(value.extensions)) errors.push("run.json: extensions must be an object");
    else {
      for (const key of ["attempts", "reviewRounds", "ciRedCycles", "windows"]) {
        const entry = value.extensions[key];
        if (!Number.isInteger(entry) || (entry as number) < 0) {
          errors.push(`run.json: extensions.${key} must be a non-negative integer`);
        }
      }
    }
  }
  if (value.pr !== null && (!Number.isInteger(value.pr) || (value.pr as number) <= 0)) {
    errors.push("run.json: pr must be a positive integer or null");
  }
  if (value.briefHash !== undefined && value.briefHash !== null && !isString(value.briefHash)) {
    errors.push("run.json: briefHash must be a string or null");
  }
  if (value.merge !== undefined && value.merge !== null) {
    if (!isObject(value.merge)) errors.push("run.json: merge must be an object or null");
    else {
      if (!["github", "local"].includes(String(value.merge.kind))) errors.push("run.json: merge.kind is invalid");
      if (!isString(value.merge.taskId) || !isSafeId(value.merge.taskId)) {
        errors.push("run.json: merge.taskId must be a safe identifier");
      }
      for (const key of ["head", "baseBefore", "branch", "title"]) {
        if (!isString(value.merge[key]) || value.merge[key] === "") {
          errors.push(`run.json: merge.${key} must be a non-empty string`);
        }
      }
      if (
        value.merge.pr !== null &&
        (!Number.isInteger(value.merge.pr) || (value.merge.pr as number) <= 0)
      ) {
        errors.push("run.json: merge.pr must be a positive integer or null");
      }
      if (!["pending", "merged"].includes(String(value.merge.status))) {
        errors.push("run.json: merge.status is invalid");
      }
      if (value.merge.commit !== undefined && value.merge.commit !== null && !isString(value.merge.commit)) {
        errors.push("run.json: merge.commit must be a string or null");
      }
      if (value.merge.reviewHead !== undefined && value.merge.reviewHead !== null && !isString(value.merge.reviewHead)) {
        errors.push("run.json: merge.reviewHead must be a string or null");
      }
    }
  }
  return errors;
}

export function validateEventsText(text: string): string[] {
  const errors: string[] = [];
  if (text === "") return errors;
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (line.trim() === "") {
      if (index !== lines.length - 1) errors.push(`events.jsonl:${index + 1}: empty line`);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      errors.push(`events.jsonl:${index + 1}: invalid JSON`);
      return;
    }
    if (!isObject(parsed)) {
      errors.push(`events.jsonl:${index + 1}: must be an object`);
      return;
    }
    if (!isString(parsed.ts) || !isString(parsed.type)) {
      errors.push(`events.jsonl:${index + 1}: requires string ts and type`);
    }
    if (parsed.actor !== undefined && parsed.actor !== "runtime") {
      errors.push(`events.jsonl:${index + 1}: actor must be runtime`);
    }
    if (parsed.data !== undefined && !isObject(parsed.data)) {
      errors.push(`events.jsonl:${index + 1}: data must be an object`);
    } else if (
      isObject(parsed.data) &&
      (parsed.type === "review_started" || parsed.type === "review_verdict")
    ) {
      const data = parsed.data;
      if (data.head !== undefined && (typeof data.head !== "string" || !/^[0-9a-f]{40}$/.test(data.head))) {
        errors.push(`events.jsonl:${index + 1}: review head must be a full 40-character git SHA`);
      }
      if (data.scope !== undefined && data.scope !== "full" && data.scope !== "delta") {
        errors.push(`events.jsonl:${index + 1}: review scope must be full or delta`);
      }
      if (data.blocking !== undefined && (!Number.isInteger(data.blocking) || (data.blocking as number) < 0)) {
        errors.push(`events.jsonl:${index + 1}: review blocking must be a non-negative integer`);
      }
      if (data.severity !== undefined) {
        if (!isObject(data.severity)) errors.push(`events.jsonl:${index + 1}: review severity must be an object`);
        else {
          for (const key of ["P0", "P1", "P2", "P3"]) {
            const value = data.severity[key];
            if (!Number.isInteger(value) || (value as number) < 0) {
              errors.push(`events.jsonl:${index + 1}: review severity.${key} must be a non-negative integer`);
            }
          }
        }
      }
      if (data.usage !== undefined && data.usage !== null) {
        if (!isObject(data.usage)) errors.push(`events.jsonl:${index + 1}: review usage must be an object or null`);
        else {
          for (const key of ["tokens", "costUsd"]) {
            const value = data.usage[key];
            if (value !== null && value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) {
              errors.push(`events.jsonl:${index + 1}: review usage.${key} must be a number or null`);
            }
          }
        }
      }
    }
  });
  return errors;
}

export function validateStateFile(path: string): string[] {
  try {
    return validateStateValue(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    return [`state.json: ${error instanceof Error ? error.message : String(error)}`];
  }
}

export function validateBoardFile(path: string): string[] {
  try {
    return validateBoardValue(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    return [`board.json: ${error instanceof Error ? error.message : String(error)}`];
  }
}

export function validateBudgetFile(path: string): string[] {
  try {
    return validateBudgetValue(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    return [`budget.json: ${error instanceof Error ? error.message : String(error)}`];
  }
}

export function validateEventsFile(path: string): string[] {
  try {
    return validateEventsText(readFileSync(path, "utf8"));
  } catch (error) {
    return [`events.jsonl: ${error instanceof Error ? error.message : String(error)}`];
  }
}

function requireString(data: Record<string, unknown>, key: string, prefix: string, errors: string[]): string {
  const value = data[key];
  if (!isString(value) || value.trim() === "") {
    errors.push(`${prefix}: ${key} must be a non-empty string`);
    return "";
  }
  return value;
}

export function parseBrief(source: string, options: { requireRole?: boolean } = {}): BriefMeta {
  const { data } = parseFrontmatter(source);
  const errors: string[] = [];
  const task = requireString(data, "task", "brief", errors);
  if (task !== "" && !isSafeId(task)) errors.push("brief: task must be a safe identifier");
  const sprint = data.sprint;
  if (!Number.isInteger(sprint) || (sprint as number) <= 0) errors.push("brief: sprint must be a positive integer");
  const slug = requireString(data, "slug", "brief", errors);
  if (slug !== "" && !/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    errors.push("brief: slug must match ^[a-z0-9][a-z0-9-]*$");
  }
  const tier = data.tier;
  if (!["T0", "T1", "T2"].includes(String(tier))) errors.push("brief: tier must be T0, T1 or T2");
  const change = requireString(data, "change", "brief", errors);
  if (change !== "" && !change.startsWith("No spec change:") && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(change)) {
    errors.push("brief: change must be an OpenSpec change id or 'No spec change: <reason>'");
  }
  const owns = data.owns;
  if (!Array.isArray(owns) || owns.length === 0 || owns.some((entry) => !isString(entry) || entry.trim() === "")) {
    errors.push("brief: owns must be a non-empty string array");
  }
  const humanGates = data.human_gates ?? [];
  if (!Array.isArray(humanGates) || humanGates.some((entry) => !isString(entry) || entry.trim() === "")) {
    errors.push("brief: human_gates must be a string array");
  }
  const rawRole = data.role;
  let role: string | undefined;
  if (rawRole !== undefined && rawRole !== null) {
    if (!isString(rawRole) || rawRole.trim() === "") {
      errors.push("brief: role must be a non-empty string");
    } else if (!isKnownRole(rawRole)) {
      errors.push(`brief: role must be one of ${ROLE_SLUGS.join(", ")}`);
    } else {
      role = rawRole;
    }
  }
  if (options.requireRole && role === undefined) {
    errors.push("brief: role is required for ready tasks");
  }
  const rawSkills = data.skills;
  let skills: string[] | undefined;
  if (rawSkills !== undefined) {
    if (!Array.isArray(rawSkills) || rawSkills.some((entry) => !isString(entry) || entry.trim() === "")) {
      errors.push("brief: skills must be a string array");
    } else {
      skills = rawSkills as string[];
    }
  }
  if (errors.length > 0) throw new Error(errors.join("; "));
  return {
    task,
    sprint: sprint as number,
    slug,
    tier: tier as Tier,
    change,
    owns: owns as string[],
    human_gates: humanGates as string[],
    ...(role === undefined ? {} : { role }),
    ...(skills === undefined ? {} : { skills }),
  };
}

export function parseReview(source: string): { meta: ReviewMeta; body: string } {
  const { data, body } = parseFrontmatter(source);
  const errors: string[] = [];
  const allowed = new Set(["task", "verdict", "pr", "round", "reviewer", "head", "blocking"]);
  for (const key of Object.keys(data)) {
    if (!allowed.has(key)) errors.push(`review: unknown key ${key}`);
  }
  const task = requireString(data, "task", "review", errors);
  if (task !== "" && !isSafeId(task)) errors.push("review: task must be a safe identifier");
  const verdict = data.verdict;
  if (verdict !== "APPROVE" && verdict !== "REQUEST_CHANGES") {
    errors.push("review: verdict must be APPROVE or REQUEST_CHANGES");
  }
  const pr = data.pr;
  if (pr !== null && !(Number.isInteger(pr) && (pr as number) > 0)) {
    errors.push("review: pr must be a positive integer or null");
  }
  const round = data.round;
  if (!Number.isInteger(round) || (round as number) < 1) errors.push("review: round must be a positive integer");
  const reviewer = requireString(data, "reviewer", "review", errors);
  let head: string | null = null;
  if (Object.hasOwn(data, "head")) {
    if (typeof data.head !== "string" || !/^[0-9a-fA-F]{40}$/.test(data.head)) {
      errors.push("review: head must be a full 40-character git SHA");
    } else {
      head = data.head.toLowerCase();
    }
  }
  const blockingRaw = data.blocking;
  const blocking: ReviewFinding[] = [];
  if (!Array.isArray(blockingRaw)) {
    errors.push("review: blocking must be an array");
  } else {
    blockingRaw.forEach((entry, index) => {
      if (!isObject(entry)) {
        errors.push(`review: blocking[${index}] must be an object`);
        return;
      }
      const keys = Object.keys(entry);
      if (keys.some((key) => !["severity", "file", "finding"].includes(key))) {
        errors.push(`review: blocking[${index}] has unknown keys`);
      }
      const severity = entry.severity;
      if (!["P0", "P1", "P2", "P3"].includes(String(severity))) {
        errors.push(`review: blocking[${index}].severity must be P0..P3`);
      }
      if (!isString(entry.file) || entry.file.trim() === "") {
        errors.push(`review: blocking[${index}].file must be a non-empty string`);
      }
      if (!isString(entry.finding) || entry.finding.trim() === "") {
        errors.push(`review: blocking[${index}].finding must be a non-empty string`);
      }
      blocking.push({
        severity: severity as ReviewFinding["severity"],
        file: String(entry.file ?? ""),
        finding: String(entry.finding ?? ""),
      });
    });
  }
  if (verdict === "REQUEST_CHANGES" && blocking.length === 0) {
    errors.push("review: REQUEST_CHANGES requires at least one blocking finding");
  }
  if (verdict === "REQUEST_CHANGES" && blocking.length > 3) {
    errors.push("review: REQUEST_CHANGES allows at most 3 blocking findings");
  }
  if (blocking.some((finding) => finding.severity === "P3") && verdict === "REQUEST_CHANGES") {
    errors.push("review: P3 findings cannot be blocking");
  }
  if (verdict === "APPROVE" && blocking.length > 0) {
    errors.push("review: APPROVE requires an empty blocking list");
  }
  if (errors.length > 0) throw new Error(errors.join("; "));
  return {
    meta: {
      task,
      verdict: verdict as ReviewMeta["verdict"],
      pr: pr as number | null,
      round: round as number,
      reviewer,
      head,
      blocking,
    },
    body,
  };
}

export function assertBriefMatches(meta: BriefMeta, taskId: string, sprint: number): void {
  if (meta.task !== taskId) throw new Error(`brief task ${meta.task} does not match ${taskId}`);
  if (meta.sprint !== sprint) throw new Error(`brief sprint ${meta.sprint} does not match ${sprint}`);
}

export function asStateFile(value: unknown): StateFile {
  return value as StateFile;
}

export function asBoardFile(value: unknown): BoardFile {
  return value as BoardFile;
}

export function asBudgetFile(value: unknown): BudgetFile {
  return value as BudgetFile;
}

export function taskById(board: BoardFile, taskId: string): BoardTask | undefined {
  return board.tasks.find((task) => task.id === taskId);
}
