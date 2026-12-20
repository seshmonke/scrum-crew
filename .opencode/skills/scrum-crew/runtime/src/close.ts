import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { BoardFile, BoardTask, BriefMeta, StateFile } from "./types.ts";
import { Store } from "./store.ts";
import { loadConfig } from "./config.ts";
import { parseBrief, parseReview } from "./schemas.ts";
import { residualPbiRegistered } from "./preflight.ts";
import { padSprint, toPosix } from "./util.ts";

export interface CloseValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  traceMarkdown: string;
  traceRows: Array<Record<string, string>>;
  doneCount: number;
}

interface RawEvent {
  ts?: string;
  run?: string | null;
  task?: string | null;
  type?: string;
  data?: Record<string, unknown>;
}

function parseEvents(path: string): { events: RawEvent[]; errors: string[] } {
  const errors: string[] = [];
  if (!existsSync(path)) return { events: [], errors };
  const events: RawEvent[] = [];
  const lines = readFileSync(path, "utf8").split(/\r?\n/);
  lines.forEach((line, index) => {
    if (line.trim() === "") return;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (typeof parsed === "object" && parsed !== null) events.push(parsed as RawEvent);
      else errors.push(`events.jsonl:${index + 1}: expected object`);
    } catch {
      errors.push(`events.jsonl:${index + 1}: invalid JSON`);
    }
  });
  return { events, errors };
}

function nonEmptyFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile() && statSync(path).size > 0;
}

function passingVerifyHeads(dir: string): Set<string> {
  const heads = new Set<string>();
  if (!existsSync(dir)) return heads;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const head of passingVerifyHeads(full)) heads.add(head);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".txt")) continue;
    const text = readFileSync(full, "utf8");
    if (!/^# verify\s*$/m.test(text)) continue;
    const result = /^result:\s*(\S+)\s*$/m.exec(text)?.[1];
    const exit = /^exit:\s*(\S+)\s*$/m.exec(text)?.[1];
    const head = /^head:\s*([0-9a-fA-F]{7,40})\s*$/m.exec(text)?.[1];
    if (result === "PASS" && exit === "0" && head !== undefined) heads.add(head.toLowerCase());
  }
  return heads;
}

function expectedReviewerNames(root: string): { primary: string; security: string; backlogPath: string } {
  try {
    const config = loadConfig(root);
    return {
      primary: config.agent.opencode.reviewerAgent,
      security: config.agent.opencode.securityReviewerAgent,
      backlogPath: config.gates.preflight.backlogPath,
    };
  } catch {
    return {
      primary: "scrum-reviewer",
      security: "scrum-security-reviewer",
      backlogPath: "docs/tasks/backlog.md",
    };
  }
}

function hasNonEmptyFile(dir: string): boolean {
  if (!existsSync(dir)) return false;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (hasNonEmptyFile(full)) return true;
    } else if (nonEmptyFile(full)) {
      return true;
    }
  }
  return false;
}

function collectChangeTasksFiles(root: string, change: string): string[] {
  const files: string[] = [];
  const active = join(root, "openspec/changes", change, "tasks.md");
  if (existsSync(active)) files.push(active);
  const archiveRoot = join(root, "openspec/changes/archive");
  if (existsSync(archiveRoot)) {
    for (const entry of readdirSync(archiveRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name !== change && !entry.name.endsWith(`-${change}`)) continue;
      const tasks = join(archiveRoot, entry.name, "tasks.md");
      if (existsSync(tasks)) files.push(tasks);
    }
  }
  return files;
}

function checkUncheckedResiduals(root: string, change: string, backlogPath: string, errors: string[]): void {
  for (const file of collectChangeTasksFiles(root, change)) {
    const rel = toPosix(relative(root, file));
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      if (!/^\s*-\s*\[\s\]\s*/.test(line)) continue;
      const block: string[] = [line];
      for (let next = index + 1; next < lines.length; next += 1) {
        const candidate = lines[next] ?? "";
        if (/^\s*-\s*\[\s*[xX ]?\s*\]\s*/.test(candidate) || /^#{1,6}\s/.test(candidate)) break;
        block.push(candidate);
      }
      const blockText = block.join("\n");
      const pbiIds = [...new Set(blockText.match(/\bPBI-[A-Z0-9][A-Z0-9-]*\b/g) ?? [])];
      if (pbiIds.length === 0) {
        const excerpt = (line.match(/^\s*-\s*\[\s\]\s*(.*)$/)?.[1] ?? line).slice(0, 120);
        errors.push(`${rel}:${index + 1}: unchecked item has no PBI residual: ${excerpt}`);
        continue;
      }
      for (const pbiId of pbiIds) {
        if (!residualPbiRegistered(root, pbiId, backlogPath)) {
          errors.push(
            `${rel}:${index + 1}: residual ${pbiId} is not registered in ${backlogPath} with owner and due date`,
          );
        }
      }
    }
  }
}

function markdownLinks(text: string): string[] {
  const links: string[] = [];
  const regex = /\[[^\]]*\]\(([^)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const target = (match[1] ?? "").trim().split("#")[0] ?? "";
    if (target === "" || /^(https?:|mailto:)/.test(target)) continue;
    links.push(target);
  }
  return links;
}

function checkLiveLinks(root: string, file: string, errors: string[]): void {
  if (!existsSync(file)) return;
  const relFile = toPosix(relative(root, file));
  const text = readFileSync(file, "utf8");
  for (const target of markdownLinks(text)) {
    const resolved = resolve(dirname(file), target);
    if (resolved !== root && !resolved.startsWith(root + sep)) {
      errors.push(`${relFile}: link escapes repository: ${target}`);
    } else if (!existsSync(resolved)) {
      errors.push(`${relFile}: broken link: ${target}`);
    }
  }
}

function latestReviewFile(root: string, pad: string, taskId: string, security = false): string | null {
  const dir = join(root, ".scrum/reviews");
  if (!existsSync(dir)) return null;
  const prefix = `${pad}-${taskId}${security ? "-security" : ""}-r`;
  let best: { filename: string; round: number } | null = null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!entry.name.startsWith(prefix) || !entry.name.endsWith(".md")) continue;
    const roundText = entry.name.slice(prefix.length, -3);
    if (!/^\d+$/.test(roundText)) continue;
    const round = Number.parseInt(roundText, 10);
    if (!best || round > best.round) best = { filename: entry.name, round };
  }
  return best?.filename ?? null;
}

function buildTrace(
  root: string,
  pad: string,
  tasks: BoardTask[],
  briefs: Map<string, BriefMeta | null>,
): { rows: Array<Record<string, string>>; markdown: string } {
  const rows: Array<Record<string, string>> = [];
  const lines = [
    "| Task | Brief | Change | PR | Review | Evidence | Status |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const task of tasks) {
    const meta = briefs.get(task.id) ?? null;
    const reviewFile = latestReviewFile(root, pad, task.id, false);
    const row = {
      Task: task.id,
      Brief: `[brief](tasks/${task.id}/brief.md)`,
      Change: meta?.change ?? "—",
      PR: typeof task.pr === "number" ? `#${task.pr}` : "—",
      Review: reviewFile ? `[r${reviewFile.slice(`${pad}-${task.id}-r`.length, -3)}](../../reviews/${reviewFile})` : "—",
      Evidence: `[evidence](tasks/${task.id}/evidence/)`,
      Status: task.status,
    };
    rows.push(row);
    lines.push(
      `| ${row.Task} | ${row.Brief} | ${row.Change} | ${row.PR} | ${row.Review} | ${row.Evidence} | ${row.Status} |`,
    );
  }
  return { rows, markdown: lines.join("\n") };
}

function parseTraceStatuses(text: string): Map<string, string> {
  const result = new Map<string, string>();
  const lines = text.split(/\r?\n/);
  let inTable = false;
  for (const line of lines) {
    if (!line.trim().startsWith("|")) {
      inTable = false;
      continue;
    }
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (!inTable) {
      if (cells.some((cell) => /^task$/i.test(cell)) && cells.some((cell) => /^status$/i.test(cell))) {
        inTable = true;
      }
      continue;
    }
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    if (cells.length < 2) continue;
    const taskCell = (cells[0] ?? "").replace(/[*`]/g, "").trim();
    const statusCell = (cells[cells.length - 1] ?? "").replace(/[*`]/g, "").trim();
    if (taskCell) result.set(taskCell, statusCell);
  }
  return result;
}

export function validateClose(
  root: string,
  sprint: number,
  store = new Store(root),
): CloseValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const pad = padSprint(sprint);
  let state: StateFile;
  let board: BoardFile;
  try {
    state = store.readState();
    board = store.readBoard();
  } catch (error) {
    return {
      ok: false,
      errors: [`cannot read control files: ${error instanceof Error ? error.message : String(error)}`],
      warnings,
      traceMarkdown: "",
      traceRows: [],
      doneCount: 0,
    };
  }
  if (state.active_run) errors.push(`active run exists: ${state.active_run}; stop/finish it before close`);
  if (state.sprint !== sprint) errors.push(`state.sprint ${String(state.sprint)} != ${sprint}`);
  const reviewerNames = expectedReviewerNames(root);
  const sprintTasks = board.tasks.filter((task) => task.sprint === sprint);
  if (sprintTasks.length === 0) errors.push(`no tasks in board.json for sprint ${pad}`);
  const briefs = new Map<string, BriefMeta | null>();
  for (const task of sprintTasks) {
    try {
      const briefPath = store.resolveBoardBrief(task);
      briefs.set(task.id, parseBrief(readFileSync(briefPath, "utf8")));
    } catch {
      briefs.set(task.id, null);
      errors.push(`task ${task.id}: brief.md is missing or invalid`);
    }
  }
  const doneTasks = sprintTasks.filter((task) => task.status === "done");
  for (const task of sprintTasks) {
    if (task.status !== "done") errors.push(`task ${task.id} is ${task.status}, expected done`);
  }
  const taskIds = new Set(sprintTasks.map((task) => task.id));
  const doneIds = new Set(doneTasks.map((task) => task.id));
  const parsedEvents = parseEvents(store.eventsPath);
  errors.push(...parsedEvents.errors);
  const doneEvents = parsedEvents.events.filter((event) => {
    if (event.type !== "task_done") return false;
    const taskId = (typeof event.task === "string" ? event.task : event.data?.task) as string | undefined;
    return taskId !== undefined && taskIds.has(taskId);
  });
  const eventCounts = new Map<string, number>();
  for (const event of doneEvents) {
    const taskId = (typeof event.task === "string" ? event.task : event.data?.task) as string;
    eventCounts.set(taskId, (eventCounts.get(taskId) ?? 0) + 1);
  }
  const missingDoneEvents = [...doneIds].filter((taskId) => !eventCounts.has(taskId));
  if (missingDoneEvents.length > 0) {
    errors.push(`missing task_done events: ${missingDoneEvents.join(", ")}`);
  }
  const duplicateDoneEvents = [...eventCounts.entries()].filter(([, count]) => count > 1);
  if (duplicateDoneEvents.length > 0) {
    errors.push(`duplicate task_done events: ${duplicateDoneEvents.map(([id]) => id).join(", ")}`);
  }
  if (doneEvents.length !== doneIds.size) {
    errors.push(`task_done events count ${doneEvents.length} != board done ${doneIds.size}`);
  }

  for (const task of doneTasks) {
    const dir = store.taskDir(sprint, task.id);
    for (const name of ["brief.md", "report.md", "handoff.md"]) {
      if (!nonEmptyFile(join(dir, name))) errors.push(`task ${task.id}: ${name} is missing or empty`);
    }
    const verifyHeads = passingVerifyHeads(join(dir, "evidence"));
    if (!hasNonEmptyFile(join(dir, "evidence"))) {
      errors.push(`task ${task.id}: evidence/ has no non-empty files`);
    } else if (verifyHeads.size === 0) {
      errors.push(`task ${task.id}: evidence has no passing verify with head`);
    }
    const meta = briefs.get(task.id) ?? null;
    const reviewHeads: Array<{ label: string; file: string; head: string | null }> = [];
    const checkReview = (security: boolean): void => {
      const file = latestReviewFile(root, pad, task.id, security);
      const label = security ? "security review" : "review";
      if (!file) {
        errors.push(`task ${task.id}: ${label} artifact missing`);
        return;
      }
      const prefix = `${pad}-${task.id}${security ? "-security" : ""}-r`;
      const fileRound = file.slice(prefix.length, -3);
      try {
        const review = parseReview(readFileSync(join(root, ".scrum/reviews", file), "utf8")).meta;
        if (review.task !== task.id) {
          errors.push(`task ${task.id}: ${label} ${file} task ${review.task} != ${task.id}`);
        }
        if (String(review.round) !== fileRound) {
          errors.push(`task ${task.id}: ${label} ${file} round ${review.round} != ${fileRound}`);
        }
        const expectedReviewer = security ? reviewerNames.security : reviewerNames.primary;
        if (review.reviewer !== expectedReviewer) {
          errors.push(
            `task ${task.id}: ${label} ${file} reviewer ${review.reviewer} != ${expectedReviewer}`,
          );
        }
        if (review.verdict !== "APPROVE") {
          errors.push(`task ${task.id}: latest ${label} ${file} is ${review.verdict}, expected APPROVE`);
        }
        const matchingEvents = parsedEvents.events.filter((event) => {
          if (event.type !== "review_verdict") return false;
          if (event.task !== task.id) return false;
          if (Boolean(event.data?.security) !== security) return false;
          return String(event.data?.round ?? "") === fileRound;
        });
        const eventHeads = matchingEvents
          .map((event) => (typeof event.data?.head === "string" ? event.data.head.toLowerCase() : null))
          .filter((head): head is string => head !== null);
        if (review.head === null) {
          if (eventHeads.length > 0) {
            errors.push(`task ${task.id}: ${label} ${file} has no head, but review_verdict records a head`);
          } else {
            warnings.push(`task ${task.id}: legacy ${label} ${file} has no head; exact-head trace is not verified`);
          }
        } else {
          if (eventHeads.length > 0 && eventHeads.some((head) => head !== review.head)) {
            errors.push(`task ${task.id}: ${label} ${file} head ${review.head} != event head ${eventHeads.join(", ")}`);
          }
          if (![...verifyHeads].some((head) => head === review.head)) {
            errors.push(`task ${task.id}: ${label} ${file} head ${review.head} has no matching passing verify evidence`);
          }
        }
        reviewHeads.push({ label, file, head: review.head });
      } catch (error) {
        errors.push(
          `task ${task.id}: ${label} ${file} is invalid: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };
    checkReview(false);
    if (meta?.tier === "T2") checkReview(true);
    if (
      reviewHeads.length === 2 &&
      reviewHeads[0]?.head !== null &&
      reviewHeads[1]?.head !== null &&
      reviewHeads[0]?.head !== reviewHeads[1]?.head
    ) {
      errors.push(`task ${task.id}: review and security review heads differ`);
    }
  }

  const changes = new Set<string>();
  for (const meta of briefs.values()) {
    if (meta && !meta.change.startsWith("No spec change:")) changes.add(meta.change);
  }
  for (const change of changes) checkUncheckedResiduals(root, change, reviewerNames.backlogPath, errors);

  const sprintFile = store.sprintFile(sprint);
  if (!existsSync(sprintFile)) errors.push(`sprint file missing: .scrum/sprints/${pad}/sprint.md`);
  if (!existsSync(store.mapPath)) errors.push("README.md: .scrum/README.md not found");
  checkLiveLinks(root, store.mapPath, errors);
  checkLiveLinks(root, sprintFile, errors);

  const trace = buildTrace(root, pad, sprintTasks, briefs);
  if (existsSync(sprintFile)) {
    const statuses = parseTraceStatuses(readFileSync(sprintFile, "utf8"));
    for (const task of sprintTasks) {
      const traced = statuses.get(task.id);
      if (traced === undefined) {
        errors.push(`trace table is stale: task ${task.id} is missing from sprint.md`);
      } else if (traced !== task.status) {
        errors.push(`trace table is stale: task ${task.id} status "${traced}" != "${task.status}"`);
      }
    }
    for (const tracedTask of statuses.keys()) {
      if (!taskIds.has(tracedTask)) {
        errors.push(`trace table is stale: unknown task ${tracedTask} in sprint.md`);
      }
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    traceMarkdown: trace.markdown,
    traceRows: trace.rows,
    doneCount: doneTasks.length,
  };
}
