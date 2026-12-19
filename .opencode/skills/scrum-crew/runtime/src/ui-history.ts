import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readdirSync, readSync, statSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { join, resolve } from "node:path";
import { redactText, sanitizeLine } from "./activity.ts";
import { parseBrief } from "./schemas.ts";
import { Store } from "./store.ts";
import { summarizeEvent, type EventRole, type RawEvent, type UiPause } from "./ui-model.ts";

export type LaneId = "run" | "task" | "prepare" | "code" | "verify" | "review" | "security" | "pr" | "merge" | "human";
export type TimelineMark = "start" | "ok" | "fail" | "return" | "wait" | "info";
export type SegmentStatus = "running" | "ok" | "fail" | "return" | "wait" | "info";
export type RoleActivityStatus = "working" | "waiting" | "idle" | "asleep" | "done";

export interface UiHistoryRun {
  id: string;
  startedAt: string | null;
  finishedAt: string | null;
  sprint: number | null;
  taskId: string | null;
  taskTitle: string | null;
  taskTier: string | null;
  status: string;
  active: boolean;
  eventCount: number;
}

export interface UiHistoryIndex {
  version: 1;
  generatedAt: string;
  runs: UiHistoryRun[];
  warnings: string[];
}

export interface UiTimelineLane {
  id: LaneId;
  title: string;
  role: EventRole;
}

export interface UiTimelineSegment {
  id: string;
  lane: LaneId;
  role: EventRole;
  label: string;
  status: SegmentStatus;
  statusLabel: string;
  startedAt: string;
  endedAt: string | null;
  entity: string | null;
  detail: string | null;
  eventIds: string[];
}

export interface UiTimelineEvent {
  id: string;
  ts: string;
  lane: LaneId;
  type: string;
  role: EventRole | null;
  mark: TimelineMark;
  text: string;
  entity: string | null;
  detail: string | null;
  segmentId: string | null;
}

export interface UiTimelineCurrent {
  lane: LaneId;
  role: EventRole;
  label: string;
  statusLabel: string;
  since: string | null;
  segmentId: string | null;
}

export interface UiTimelineRole {
  id: EventRole;
  name: string;
  status: RoleActivityStatus;
  statusLabel: string;
}

export interface UiTimelineRun {
  id: string;
  sprint: number | null;
  taskId: string | null;
  taskTitle: string | null;
  taskTier: string | null;
  status: string;
  active: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string | null;
  attempts: number;
  reviewRounds: number;
  pr: number | null;
  commit: string | null;
  usage: { tokens: number | null; costUsd: number | null; usageMissing: boolean };
  pause: UiPause | null;
  lastError: string | null;
  warnings: string[];
}

export interface UiTimeline {
  version: 1;
  generatedAt: string;
  run: UiTimelineRun;
  lanes: UiTimelineLane[];
  roles: UiTimelineRole[];
  segments: UiTimelineSegment[];
  events: UiTimelineEvent[];
  current: UiTimelineCurrent | null;
  warnings: string[];
}

export interface UiHistoryReader {
  listRuns(options?: { now?: Date }): UiHistoryIndex;
  getTimeline(runId: string, options?: { now?: Date }): UiTimeline | null;
}

export interface HistoryReaderOptions {
  maxEvents?: number;
}

const LANE_META: Record<LaneId, { title: string; role: EventRole }> = {
  run: { title: "Запуск", role: "runtime" },
  task: { title: "Задача", role: "runtime" },
  prepare: { title: "Подготовка", role: "runtime" },
  code: { title: "Код", role: "worker" },
  verify: { title: "Проверки", role: "runtime" },
  review: { title: "Ревью", role: "reviewer" },
  security: { title: "Безопасность", role: "security" },
  pr: { title: "PR и CI", role: "runtime" },
  merge: { title: "Вливание", role: "runtime" },
  human: { title: "Человек", role: "human" },
};

const LANE_ORDER: LaneId[] = ["run", "task", "prepare", "code", "verify", "review", "security", "pr", "merge", "human"];
const ROLE_ORDER: EventRole[] = ["runtime", "worker", "reviewer", "security", "human"];
const ROLE_NAMES: Record<EventRole, string> = {
  runtime: "Runtime",
  worker: "Worker",
  reviewer: "Reviewer",
  security: "Security",
  human: "Человек",
};
const TERMINAL_STATUSES = new Set(["finished", "stopped", "failed", "escalated"]);
const VALID_STATUSES = new Set(["running", "paused", "stopped", "finished", "escalated", "failed"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function isSafeRunId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) && !value.includes("..");
}

function asIso(value: unknown): string | null {
  const raw = asString(value);
  if (!raw) return null;
  if (!Number.isFinite(Date.parse(raw))) return null;
  const cleaned = sanitizeLine(raw, 40);
  return cleaned || null;
}

function cleanOptional(value: unknown, maxLength: number): string | null {
  const raw = asString(value);
  if (!raw) return null;
  const cleaned = sanitizeLine(raw, maxLength);
  return cleaned || null;
}

function cleanGates(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => sanitizeLine(item, 32))
    .filter(Boolean)
    .slice(0, 6);
}

function normalizePause(value: unknown): UiPause | null {
  if (!isRecord(value)) return null;
  const reason = typeof value.reason === "string" && value.reason.trim() ? sanitizeLine(value.reason, 32) : "unknown";
  const questionId = cleanOptional(value.questionId, 16);
  return { reason, questionId, gates: cleanGates(value.gates) };
}

function pauseStatusLabel(reason: unknown): string {
  switch (asString(reason)) {
    case "question":
      return "ждёт ответа";
    case "human_gate":
      return "ждёт подтверждения";
    case "budget":
      return "пауза: бюджет";
    case "attempts":
      return "пауза: попытки";
    case "review_rounds":
      return "пауза: раунды ревью";
    case "ci_red":
      return "пауза: CI";
    case "task_timeout":
      return "пауза: время задачи";
    case "error":
      return "пауза: ошибка";
    case "stopped":
      return "остановлен";
    default:
      return "пауза";
  }
}

function runStatusLabel(status: string): string {
  switch (status) {
    case "running":
      return "идёт";
    case "finished":
      return "завершён";
    case "stopped":
      return "остановлен";
    case "failed":
      return "ошибка";
    case "escalated":
      return "нужно вмешательство";
    case "paused":
      return "пауза";
    default:
      return "неизвестно";
  }
}

function runSegmentStatus(status: string): SegmentStatus {
  switch (status) {
    case "running":
      return "running";
    case "finished":
      return "ok";
    case "stopped":
    case "failed":
    case "escalated":
      return "fail";
    case "paused":
      return "wait";
    default:
      return "info";
  }
}

interface CachedEvent {
  id: string;
  ts: string;
  tsMs: number;
  order: number;
  run: string;
  task: string | null;
  type: string;
  data: Record<string, unknown>;
}

interface EventCache {
  exists: boolean;
  offset: number;
  size: number;
  mtimeMs: number;
  dev: number;
  ino: number;
  anchor: string;
  pending: string;
  events: CachedEvent[];
  truncated: boolean;
  nextOrder: number;
}

const ANCHOR_BYTES = 64;

function anchorFromFd(fd: number, end: number): string | null {
  const length = Math.min(ANCHOR_BYTES, end);
  if (length <= 0) return "";
  const buffer = Buffer.alloc(length);
  let read = 0;
  const start = end - length;
  while (read < length) {
    const count = readSync(fd, buffer, read, length - read, start + read);
    if (count <= 0) return null;
    read += count;
  }
  return buffer.toString("hex");
}

function anchorMatches(path: string, end: number, expected: string): boolean {
  if (!expected) return false;
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const actual = anchorFromFd(fd, end);
    return actual !== null && actual === expected;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

function parseEventLine(line: string, order: number): CachedEvent | null {
  if (!line.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const ts = asIso(parsed.ts);
  if (!ts) return null;
  const type = cleanOptional(parsed.type, 40);
  if (!type) return null;
  const runRaw = asString(parsed.run);
  if (!runRaw) return null;
  const run = sanitizeLine(runRaw, 80);
  if (!isSafeRunId(run)) return null;
  const task = cleanOptional(parsed.task, 24);
  const data = isRecord(parsed.data) ? parsed.data : {};
  const id = createHash("sha1").update(line).digest("hex").slice(0, 12);
  return { id, ts, tsMs: Date.parse(ts), order, run, task, type, data };
}

function findCommit(events: CachedEvent[]): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event) continue;
    if (event.type !== "merged" && event.type !== "task_done") continue;
    const raw = asString(event.data.commit);
    if (!raw) continue;
    const cleaned = sanitizeLine(raw, 40);
    if (cleaned) return cleaned.slice(0, 7);
  }
  return null;
}

function findPr(runJson: Record<string, unknown> | null, events: CachedEvent[]): number | null {
  if (runJson) {
    const value = asFiniteNumber(runJson.pr);
    if (value !== null) return value;
  }
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event) continue;
    const value = asFiniteNumber(event.data.pr);
    if (value !== null && (event.type === "pr_opened" || event.type === "pr_updated" || event.type === "merged" || event.type === "checks_passed" || event.type === "checks_failed")) {
      return value;
    }
  }
  return null;
}

interface RunInfo {
  id: string;
  runJson: Record<string, unknown> | null;
  events: CachedEvent[];
  active: boolean;
  status: string;
  sprint: number | null;
  taskId: string | null;
  taskTitle: string | null;
  taskTier: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string | null;
  warnings: string[];
}

export function createHistoryReader(rootInput: string, options: HistoryReaderOptions = {}): UiHistoryReader {
  const maxEvents = Math.max(1, Math.floor(options.maxEvents ?? 20_000));
  const root = resolve(rootInput);
  const store = new Store(root);
  const cache: EventCache = {
    exists: false,
    offset: 0,
    size: 0,
    mtimeMs: 0,
    dev: -1,
    ino: -1,
    anchor: "",
    pending: "",
    events: [],
    truncated: false,
    nextOrder: 0,
  };

  function resetCache(): void {
    cache.exists = false;
    cache.offset = 0;
    cache.size = 0;
    cache.mtimeMs = 0;
    cache.dev = -1;
    cache.ino = -1;
    cache.anchor = "";
    cache.pending = "";
    cache.events = [];
    cache.truncated = false;
    cache.nextOrder = 0;
  }

  function consumeText(text: string): void {
    let buffer = cache.pending + text;
    const lastNewline = buffer.lastIndexOf("\n");
    if (lastNewline < 0) {
      cache.pending = buffer;
      return;
    }
    const complete = buffer.slice(0, lastNewline);
    cache.pending = buffer.slice(lastNewline + 1);
    for (const line of complete.split("\n")) {
      const parsed = parseEventLine(line, cache.nextOrder);
      if (!parsed) continue;
      cache.nextOrder += 1;
      cache.events.push(parsed);
      if (cache.events.length > maxEvents) {
        cache.events.splice(0, cache.events.length - maxEvents);
        cache.truncated = true;
      }
    }
  }

  function refresh(): void {
    let stat;
    try {
      stat = statSync(store.eventsPath);
    } catch {
      resetCache();
      return;
    }
    if (!stat.isFile()) {
      resetCache();
      return;
    }
    if (cache.exists && cache.size === stat.size && cache.mtimeMs === stat.mtimeMs) return;
    const appendable =
      cache.exists &&
      stat.size > cache.offset &&
      stat.dev === cache.dev &&
      stat.ino === cache.ino &&
      anchorMatches(store.eventsPath, cache.offset, cache.anchor);
    if (!appendable) resetCache();

    let fd: number | null = null;
    try {
      fd = openSync(store.eventsPath, "r");
      const decoder = new StringDecoder("utf8");
      const buffer = Buffer.alloc(1 << 20);
      let position = cache.offset;
      const end = stat.size;
      while (position < end) {
        const wanted = Math.min(buffer.length, end - position);
        const read = readSync(fd, buffer, 0, wanted, position);
        if (read <= 0) break;
        position += read;
        const text = decoder.write(buffer.subarray(0, read));
        if (text) consumeText(text);
      }
      const tail = decoder.end();
      if (tail) consumeText(tail);
      cache.exists = true;
      cache.offset = position;
      cache.size = position;
      cache.mtimeMs = stat.mtimeMs;
      cache.dev = stat.dev;
      cache.ino = stat.ino;
      cache.anchor = anchorFromFd(fd, position) ?? "";
    } catch {
      resetCache();
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // ignore close errors
        }
      }
    }
  }

  function truncationWarning(): string | null {
    return cache.truncated ? `История событий обрезана: показаны последние ${maxEvents} событий.` : null;
  }

  function eventsByRun(): Map<string, CachedEvent[]> {
    const grouped = new Map<string, CachedEvent[]>();
    for (const event of cache.events) {
      const list = grouped.get(event.run);
      if (list) list.push(event);
      else grouped.set(event.run, [event]);
    }
    return grouped;
  }

  function runDirs(): string[] {
    let entries: string[];
    try {
      entries = readdirSync(join(store.scrumDir, "runs"));
    } catch {
      return [];
    }
    return entries.filter((entry) => isSafeRunId(entry)).sort();
  }

  function readStateInfo(): { activeRun: string | null; sprint: number | null } {
    try {
      const raw: unknown = JSON.parse(readFileSync(store.statePath, "utf8"));
      if (!isRecord(raw)) return { activeRun: null, sprint: null };
      const activeRaw = asString(raw.active_run);
      const activeRun = activeRaw && isSafeRunId(activeRaw) ? activeRaw : null;
      const sprint = asFiniteNumber(raw.sprint);
      return { activeRun, sprint: sprint !== null && Number.isInteger(sprint) && sprint > 0 ? sprint : null };
    } catch {
      return { activeRun: null, sprint: null };
    }
  }

  function readTaskTitles(): { titles: Map<string, string>; warning: string | null } {
    const titles = new Map<string, string>();
    if (!existsSync(store.boardPath)) {
      return { titles, warning: "board.json не найден — названия задач недоступны." };
    }
    try {
      const raw: unknown = JSON.parse(readFileSync(store.boardPath, "utf8"));
      if (!isRecord(raw) || !Array.isArray(raw.tasks)) {
        return { titles, warning: "Не удалось прочитать board.json — названия задач могут быть неполными." };
      }
      for (const task of raw.tasks) {
        if (!isRecord(task)) continue;
        const id = cleanOptional(task.id, 24);
        const title = cleanOptional(task.title, 80);
        if (id && title) titles.set(id, title);
      }
      return { titles, warning: null };
    } catch {
      return { titles, warning: "Не удалось прочитать board.json — названия задач могут быть неполными." };
    }
  }

  function readTier(sprint: number | null, taskId: string | null): { tier: string | null; warning: string | null } {
    if (sprint === null || !taskId || !isSafeRunId(taskId)) return { tier: null, warning: null };
    try {
      const meta = parseBrief(readFileSync(join(store.taskDir(sprint, taskId), "brief.md"), "utf8"));
      return { tier: meta.tier ? sanitizeLine(meta.tier, 4) : null, warning: null };
    } catch {
      return {
        tier: null,
        warning: `Не удалось прочитать brief.md задачи ${taskId} — tier и дорожка безопасности могут быть неполными.`,
      };
    }
  }

  function readRunJson(id: string): { json: Record<string, unknown> | null; warning: string | null } {
    const path = store.runStatePath(id);
    const warning = `Не удалось прочитать run.json запуска ${id}.`;
    if (!existsSync(path)) {
      return { json: null, warning };
    }
    try {
      const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (!isRecord(raw) || raw.id !== id) {
        return { json: null, warning };
      }
      return { json: raw, warning: null };
    } catch {
      return { json: null, warning };
    }
  }

  function collectWarnings(runWarnings: (string | null)[]): string[] {
    const warnings: string[] = [];
    const add = (value: string | null): void => {
      if (value && !warnings.includes(value)) warnings.push(value);
    };
    for (const warning of runWarnings) add(warning);
    add(truncationWarning());
    return warnings;
  }

  function buildRunInfo(
    id: string,
    events: CachedEvent[],
    titles: Map<string, string>,
    boardWarning: string | null,
    stateInfo: { activeRun: string | null; sprint: number | null },
  ): RunInfo {
    const { json, warning } = readRunJson(id);
    const warnings: string[] = [];
    if (warning) warnings.push(warning);
    const rawStatus = json ? asString(json.status) : null;
    let status = rawStatus && VALID_STATUSES.has(rawStatus) ? rawStatus : "unknown";
    if (status === "unknown" && events.length > 0) {
      const types = new Set(events.map((event) => event.type));
      if (types.has("run_finished")) status = "finished";
      else if (types.has("run_stopped")) status = "stopped";
      else if (types.has("escalated")) status = "escalated";
    }
    const terminal = TERMINAL_STATUSES.has(status);
    const active = !terminal && (stateInfo.activeRun === id || (stateInfo.activeRun === null && status === "running"));
    const sorted = [...events].sort((a, b) => a.tsMs - b.tsMs || a.order - b.order);
    const firstTs = sorted[0]?.ts ?? null;
    const lastTs = sorted.at(-1)?.ts ?? null;
    let sprint: number | null = null;
    if (json) {
      const value = asFiniteNumber(json.sprint);
      if (value !== null && Number.isInteger(value) && value > 0) sprint = value;
    }
    if (sprint === null) sprint = stateInfo.sprint;
    let taskId: string | null = json ? cleanOptional(json.taskId, 24) : null;
    if (!taskId) {
      for (let index = sorted.length - 1; index >= 0; index -= 1) {
        const task = sorted[index]?.task;
        if (task) {
          taskId = task;
          break;
        }
      }
    }
    const startedAt = (json ? asIso(json.createdAt) : null) ?? firstTs;
    const updatedAt = (json ? asIso(json.updatedAt) : null) ?? lastTs;
    const finishedAt = terminal ? updatedAt ?? lastTs ?? startedAt : null;
    if (taskId && boardWarning) warnings.push(boardWarning);
    const tierInfo = readTier(sprint, taskId);
    if (tierInfo.warning) warnings.push(tierInfo.warning);
    return {
      id,
      runJson: json,
      events: sorted,
      active,
      status,
      sprint,
      taskId,
      taskTitle: taskId ? titles.get(taskId) ?? null : null,
      taskTier: tierInfo.tier,
      startedAt,
      finishedAt,
      updatedAt,
      warnings,
    };
  }

  function sortedRunIds(grouped: Map<string, CachedEvent[]>): string[] {
    const ids = new Set<string>([...grouped.keys(), ...runDirs()]);
    return [...ids].filter((id) => isSafeRunId(id));
  }

  function listRuns(opts: { now?: Date } = {}): UiHistoryIndex {
    const now = opts.now ?? new Date();
    const generatedAt = now.toISOString();
    refresh();
    const grouped = eventsByRun();
    const { titles, warning: boardWarning } = readTaskTitles();
    const stateInfo = readStateInfo();
    const ids = sortedRunIds(grouped);
    const items = ids.map((id) => buildRunInfo(id, grouped.get(id) ?? [], titles, boardWarning, stateInfo));
    items.sort((a, b) => {
      const aMs = a.startedAt ? Date.parse(a.startedAt) : 0;
      const bMs = b.startedAt ? Date.parse(b.startedAt) : 0;
      if (aMs !== bMs) return bMs - aMs;
      return b.id.localeCompare(a.id);
    });
    const warnings = collectWarnings(items.flatMap((item) => item.warnings));
    if (items.length === 0) warnings.push("Запусков пока нет: в .scrum нет истории запусков.");
    const runs: UiHistoryRun[] = items.map((item) => ({
      id: item.id,
      startedAt: item.startedAt,
      finishedAt: item.finishedAt,
      sprint: item.sprint,
      taskId: item.taskId,
      taskTitle: item.taskTitle,
      taskTier: item.taskTier,
      status: item.status,
      active: item.active,
      eventCount: item.events.length,
    }));
    return { version: 1, generatedAt, runs, warnings };
  }

  function getTimeline(runId: string, opts: { now?: Date } = {}): UiTimeline | null {
    if (!isSafeRunId(runId)) return null;
    const now = opts.now ?? new Date();
    const generatedAt = now.toISOString();
    refresh();
    const grouped = eventsByRun();
    const events = grouped.get(runId) ?? [];
    if (!existsSync(store.runDir(runId)) && events.length === 0) return null;
    const { titles, warning: boardWarning } = readTaskTitles();
    const stateInfo = readStateInfo();
    const info = buildRunInfo(runId, events, titles, boardWarning, stateInfo);
    const runWarnings = [...info.warnings];
    if (info.events.length === 0) runWarnings.push(`В запуске ${runId} пока нет событий.`);
    const warnings = collectWarnings(runWarnings);

    const runJson = info.runJson ?? {};
    const worktree = asString(runJson.worktree);
    const redact = (value: string, maxLength: number): string =>
      redactText(value, { worktree, root, maxLength });
    const detailText = (value: string, maxLength = 160): string | null => {
      const cleaned = redact(value, maxLength);
      return cleaned || null;
    };

    const segments: UiTimelineSegment[] = [];
    const timelineEvents: UiTimelineEvent[] = [];
    let segmentSeq = 0;
    function makeSegment(
      lane: LaneId,
      label: string,
      startedAt: string,
      opts: {
        role?: EventRole;
        status?: SegmentStatus;
        statusLabel?: string;
        entity?: string | null;
        detail?: string | null;
      } = {},
    ): UiTimelineSegment {
      segmentSeq += 1;
      const segment: UiTimelineSegment = {
        id: `seg-${segmentSeq}`,
        lane,
        role: opts.role ?? LANE_META[lane].role,
        label: sanitizeLine(label, 60),
        status: opts.status ?? "running",
        statusLabel: sanitizeLine(opts.statusLabel ?? "идёт", 60),
        startedAt,
        endedAt: null,
        entity: opts.entity ? sanitizeLine(opts.entity, 60) : null,
        detail: opts.detail ?? null,
        eventIds: [],
      };
      segments.push(segment);
      return segment;
    }
    function closeSegment(segment: UiTimelineSegment, ts: string, status: SegmentStatus, statusLabel: string, detail?: string | null): void {
      segment.endedAt = ts;
      segment.status = status;
      segment.statusLabel = sanitizeLine(statusLabel, 60);
      if (detail !== undefined) segment.detail = detail;
    }

    const terminal = TERMINAL_STATUSES.has(info.status);
    const startedAt = info.startedAt ?? info.events[0]?.ts ?? generatedAt;
    const runSeg = makeSegment("run", "запуск", startedAt, {
      status: runSegmentStatus(info.status),
      statusLabel: runStatusLabel(info.status),
      entity: info.id,
    });
    let taskSeg: UiTimelineSegment | null = null;
    let stage: UiTimelineSegment | null = null;
    let prevTs: string | null = null;
    let lastAttempt: number | null = null;
    const taskSegments = new Map<string, UiTimelineSegment>();

    function closeStage(ts: string, status: SegmentStatus, statusLabel: string, detail?: string | null): void {
      if (!stage) return;
      closeSegment(stage, ts, status, statusLabel, detail);
      stage = null;
    }

    function pushEvent(
      cached: CachedEvent,
      summary: ReturnType<typeof summarizeEvent>,
      lane: LaneId,
      mark: TimelineMark,
      options: {
        entity?: string | null;
        detail?: string | null;
        segmentId?: string | null;
        role?: EventRole | null;
      } = {},
    ): UiTimelineEvent {
      const event: UiTimelineEvent = {
        id: cached.id,
        ts: cached.ts,
        lane,
        type: cached.type,
        role: options.role ?? summary.role ?? LANE_META[lane].role,
        mark,
        text: summary.text,
        entity: options.entity ? sanitizeLine(options.entity, 60) : null,
        detail: options.detail ?? null,
        segmentId: options.segmentId ?? null,
      };
      timelineEvents.push(event);
      if (event.segmentId) {
        const segment = segments.find((item) => item.id === event.segmentId);
        if (segment) segment.eventIds.push(event.id);
      }
      return event;
    }

    function currentTaskSeg(cached: CachedEvent): UiTimelineSegment | null {
      if (taskSeg && cached.task && taskSeg.entity === cached.task) return taskSeg;
      if (cached.task) return taskSegments.get(cached.task) ?? taskSeg;
      return taskSeg;
    }

    for (const cached of info.events) {
      const ts = cached.ts;
      const summary = summarizeEvent(
        { ts: cached.ts, run: cached.run, task: cached.task, type: cached.type, data: cached.data } satisfies RawEvent,
        { taskTier: info.taskTier },
      );
      const data = cached.data;
      const previous = prevTs ?? ts;
      const taskEntity = cached.task ?? null;

      switch (cached.type) {
        case "run_started": {
          pushEvent(cached, summary, "run", "start", { segmentId: runSeg.id, entity: info.id });
          break;
        }
        case "run_resumed": {
          if (stage?.lane === "human") closeStage(ts, "ok", "продолжен");
          pushEvent(cached, summary, "run", "start", { segmentId: runSeg.id, entity: info.id });
          break;
        }
        case "run_finished": {
          closeStage(ts, "wait", "прервано");
          pushEvent(cached, summary, "run", "ok", { segmentId: runSeg.id, entity: info.id });
          break;
        }
        case "run_stopped": {
          closeStage(ts, "wait", "остановлен");
          pushEvent(cached, summary, "run", "fail", { segmentId: runSeg.id, entity: info.id });
          break;
        }
        case "stop_requested": {
          pushEvent(cached, summary, "run", "wait", { segmentId: runSeg.id, entity: info.id });
          break;
        }
        case "limit_reached": {
          pushEvent(cached, summary, "run", "wait", { segmentId: runSeg.id });
          break;
        }
        case "escalated": {
          closeStage(ts, "wait", "прервано");
          pushEvent(cached, summary, "run", "fail", { segmentId: runSeg.id });
          break;
        }
        case "budget_warning": {
          pushEvent(cached, summary, "run", "wait", { segmentId: runSeg.id });
          break;
        }
        case "budget_paused": {
          pushEvent(cached, summary, "run", "wait", { segmentId: runSeg.id });
          break;
        }
        case "cleanup_failed": {
          pushEvent(cached, summary, "run", "fail", { segmentId: runSeg.id });
          break;
        }
        case "task_picked": {
          closeStage(ts, "wait", "прервано");
          const tier = cleanOptional(data.tier, 4);
          const taskId = taskEntity ?? info.taskId ?? "задача";
          taskSeg = makeSegment("task", `задача ${taskId}`, ts, {
            status: "running",
            statusLabel: "в работе",
            entity: taskId,
          });
          taskSegments.set(taskId, taskSeg);
          const prepare = makeSegment("prepare", "подготовка", ts, { status: "running", statusLabel: "идёт" });
          stage = prepare;
          pushEvent(cached, summary, "task", "start", {
            segmentId: taskSeg.id,
            entity: tier ? `${taskId} · ${tier}` : taskId,
          });
          break;
        }
        case "task_done": {
          const seg = currentTaskSeg(cached);
          if (seg) closeSegment(seg, ts, "ok", "готова");
          taskSeg = null;
          pushEvent(cached, summary, "task", "ok", {
            segmentId: seg?.id ?? null,
            entity: taskEntity,
          });
          break;
        }
        case "deferred": {
          const seg = currentTaskSeg(cached);
          if (seg) closeSegment(seg, ts, "wait", "отложена");
          taskSeg = null;
          pushEvent(cached, summary, "task", "wait", {
            segmentId: seg?.id ?? null,
            entity: taskEntity,
          });
          break;
        }
        case "attempt_started": {
          const attempt = asFiniteNumber(data.attempt);
          if (attempt !== null) lastAttempt = attempt;
          const isFixing = asString(data.phase) === "FIXING";
          if (stage) {
            if (stage.lane === "prepare") closeStage(ts, "ok", "готова");
            else if (stage.lane === "human") closeStage(ts, "ok", "продолжен");
            else closeStage(ts, "ok", "завершено");
          }
          const label = attempt !== null ? `${isFixing ? "исправление" : "попытка"} ${attempt}` : isFixing ? "исправление" : "попытка";
          stage = makeSegment("code", label, ts, {
            status: "running",
            statusLabel: "идёт",
            entity: attempt !== null ? `попытка ${attempt}` : null,
          });
          pushEvent(cached, summary, "code", "start", {
            segmentId: stage.id,
            entity: attempt !== null ? `попытка ${attempt}` : null,
          });
          break;
        }
        case "worker_finished": {
          const stopped = data.stopped === true;
          const timedOut = data.timedOut === true;
          const exit = asFiniteNumber(data.exit);
          let status: SegmentStatus = "fail";
          let statusLabel = "ошибка";
          let mark: TimelineMark = "fail";
          if (stopped) {
            status = "wait";
            statusLabel = "остановлен";
            mark = "wait";
          } else if (timedOut) {
            statusLabel = "таймаут";
          } else if (exit === 0) {
            status = "ok";
            statusLabel = "закончил";
            mark = "ok";
          }
          let seg: UiTimelineSegment;
          if (stage?.lane === "code") {
            closeSegment(stage, ts, status, statusLabel);
            seg = stage;
            stage = null;
          } else {
            seg = makeSegment("code", lastAttempt !== null ? `попытка ${lastAttempt}` : "работа", previous, {
              status,
              statusLabel,
              entity: lastAttempt !== null ? `попытка ${lastAttempt}` : null,
            });
            seg.endedAt = ts;
          }
          pushEvent(cached, summary, "code", mark, {
            segmentId: seg.id,
            entity: lastAttempt !== null ? `попытка ${lastAttempt}` : null,
          });
          if (!stopped && !timedOut && exit === 0) {
            stage = makeSegment("verify", "проверки", ts, { status: "running", statusLabel: "идут" });
          }
          break;
        }
        case "red_probe_passed":
        case "red_probe_failed": {
          const mark: TimelineMark = cached.type === "red_probe_passed" ? "ok" : "fail";
          pushEvent(cached, summary, "verify", mark, {
            segmentId: stage?.lane === "verify" ? stage.id : null,
          });
          break;
        }
        case "verify_passed": {
          const merge = data.merge === true;
          let seg: UiTimelineSegment | null = stage?.lane === "verify" ? stage : null;
          if (seg) {
            if (merge) seg.label = "проверки перед вливанием";
            closeSegment(seg, ts, "ok", "прошли");
            stage = null;
          } else {
            seg = makeSegment("verify", merge ? "проверки перед вливанием" : "проверки", previous, {
              status: "ok",
              statusLabel: "прошли",
            });
            seg.endedAt = ts;
          }
          pushEvent(cached, summary, "verify", "ok", { segmentId: seg.id });
          break;
        }
        case "verify_failed": {
          const merge = data.merge === true;
          const rawReasons = Array.isArray(data.reasons)
            ? data.reasons.filter((item): item is string => typeof item === "string").join("; ")
            : "";
          const detail = rawReasons ? detailText(rawReasons) : null;
          let seg: UiTimelineSegment | null = stage?.lane === "verify" ? stage : null;
          if (seg) {
            if (merge) seg.label = "проверки перед вливанием";
            closeSegment(seg, ts, "fail", "не прошли", detail);
            stage = null;
          } else {
            seg = makeSegment("verify", merge ? "проверки перед вливанием" : "проверки", previous, {
              status: "fail",
              statusLabel: "не прошли",
              detail,
            });
            seg.endedAt = ts;
          }
          pushEvent(cached, summary, "verify", "fail", { segmentId: seg.id, detail });
          break;
        }
        case "review_started": {
          const security = data.security === true;
          const lane: LaneId = security ? "security" : "review";
          const round = asFiniteNumber(data.round) ?? 0;
          if (stage) closeStage(ts, "ok", "завершено");
          const label = `${security ? "безопасность" : "ревью"} r${round}`;
          stage = makeSegment(lane, label, ts, {
            role: security ? "security" : "reviewer",
            status: "running",
            statusLabel: "идёт",
            entity: `раунд ${round}`,
          });
          pushEvent(cached, summary, lane, "start", {
            segmentId: stage.id,
            entity: `раунд ${round}`,
            role: security ? "security" : "reviewer",
          });
          break;
        }
        case "review_verdict": {
          const security = data.security === true;
          const lane: LaneId = security ? "security" : "review";
          const round = asFiniteNumber(data.round) ?? 0;
          const blocking = asFiniteNumber(data.blocking) ?? 0;
          const verdict = asString(data.verdict);
          let status: SegmentStatus = "info";
          let statusLabel = "вердикт";
          let mark: TimelineMark = "info";
          if (verdict === "APPROVE") {
            status = "ok";
            statusLabel = "одобрено";
            mark = "ok";
          } else if (verdict === "REQUEST_CHANGES") {
            status = "return";
            statusLabel = blocking > 0 ? `на доработку (${blocking})` : "на доработку";
            mark = "return";
          }
          const detail = blocking > 0 ? `блокеров: ${blocking}` : null;
          let seg: UiTimelineSegment | null = stage?.lane === lane ? stage : null;
          if (seg) {
            closeSegment(seg, ts, status, statusLabel, detail);
            stage = null;
          } else {
            seg = makeSegment(lane, `${security ? "безопасность" : "ревью"} r${round}`, previous, {
              role: security ? "security" : "reviewer",
              status,
              statusLabel,
              entity: `раунд ${round}`,
              detail,
            });
            seg.endedAt = ts;
          }
          pushEvent(cached, summary, lane, mark, {
            segmentId: seg.id,
            entity: `раунд ${round}`,
            detail,
            role: security ? "security" : "reviewer",
          });
          break;
        }
        case "pr_opened": {
          const pr = asFiniteNumber(data.pr);
          const label = pr !== null ? `PR #${pr}` : "PR";
          if (stage) closeStage(ts, "ok", "завершено");
          stage = makeSegment("pr", label, ts, {
            status: "running",
            statusLabel: "открыт",
            entity: label,
          });
          pushEvent(cached, summary, "pr", "start", { segmentId: stage.id, entity: label });
          break;
        }
        case "pr_updated": {
          const pr = asFiniteNumber(data.pr);
          const label = pr !== null ? `PR #${pr}` : "PR";
          if (stage?.lane !== "pr") {
            if (stage) closeStage(ts, "ok", "завершено");
            stage = makeSegment("pr", label, previous, {
              status: "running",
              statusLabel: "обновлён",
              entity: label,
            });
          } else {
            stage.statusLabel = "обновлён";
          }
          pushEvent(cached, summary, "pr", "info", { segmentId: stage.id, entity: label });
          break;
        }
        case "checks_passed":
        case "checks_failed": {
          const passed = cached.type === "checks_passed";
          const pr = asFiniteNumber(data.pr);
          const label = pr !== null ? `PR #${pr}` : "PR";
          const detail = passed ? null : detailText(asString(data.detail) ?? "");
          let seg: UiTimelineSegment | null = stage?.lane === "pr" ? stage : null;
          if (seg) {
            closeSegment(seg, ts, passed ? "ok" : "fail", passed ? "CI прошёл" : "CI не прошёл", detail);
            stage = null;
          } else {
            seg = makeSegment("pr", label, previous, {
              status: passed ? "ok" : "fail",
              statusLabel: passed ? "CI прошёл" : "CI не прошёл",
              entity: label,
              detail,
            });
            seg.endedAt = ts;
          }
          pushEvent(cached, summary, "pr", passed ? "ok" : "fail", {
            segmentId: seg.id,
            entity: label,
            detail,
          });
          break;
        }
        case "merged": {
          const pr = asFiniteNumber(data.pr);
          const rawCommit = asString(data.commit);
          const commit = rawCommit ? sanitizeLine(rawCommit, 40).slice(0, 7) : "";
          const entity = commit ? `коммит ${commit}` : pr !== null ? `PR #${pr}` : null;
          if (stage?.lane === "pr") {
            closeSegment(stage, ts, "ok", "влито");
            stage = null;
          } else if (stage) {
            closeStage(ts, "ok", "завершено");
          }
          const mergeSeg = makeSegment("merge", "вливание", previous, {
            status: "ok",
            statusLabel: "влито",
            entity,
          });
          mergeSeg.endedAt = ts;
          pushEvent(cached, summary, "merge", "ok", { segmentId: mergeSeg.id, entity });
          break;
        }
        case "question_asked": {
          const questionId = cleanOptional(data.questionId, 16);
          if (stage && stage.lane !== "human") closeStage(ts, "wait", "ждёт");
          if (!stage) {
            stage = makeSegment("human", "вопрос", ts, {
              status: "wait",
              statusLabel: "ждёт ответа",
              entity: questionId,
            });
          }
          pushEvent(cached, summary, "human", "wait", {
            segmentId: stage.id,
            entity: questionId,
          });
          break;
        }
        case "human_gate_requested": {
          const gates = cleanGates(data.gates);
          const entity = gates.length > 0 ? gates.join(", ") : null;
          if (stage && stage.lane !== "human") closeStage(ts, "wait", "ждёт");
          if (!stage) {
            stage = makeSegment("human", "подтверждение", ts, {
              status: "wait",
              statusLabel: "ждёт подтверждения",
              entity,
            });
          }
          pushEvent(cached, summary, "human", "wait", { segmentId: stage.id, entity });
          break;
        }
        case "paused": {
          const reason = asString(data.reason);
          const questionId = cleanOptional(data.questionId, 16);
          if (stage && stage.lane !== "human") closeStage(ts, "wait", "ждёт");
          if (!stage) {
            const label = reason === "human_gate" ? "подтверждение" : "пауза";
            stage = makeSegment("human", label, ts, {
              status: "wait",
              statusLabel: pauseStatusLabel(reason),
              entity: questionId,
            });
          }
          pushEvent(cached, summary, "human", "wait", {
            segmentId: stage.id,
            entity: questionId,
          });
          break;
        }
        case "question_answered": {
          let seg: UiTimelineSegment | null = stage?.lane === "human" ? stage : null;
          if (seg) {
            closeSegment(seg, ts, "ok", "ответ получен");
            stage = null;
          } else {
            seg = makeSegment("human", "вопрос", previous, { status: "ok", statusLabel: "ответ получен" });
            seg.endedAt = ts;
          }
          pushEvent(cached, summary, "human", "ok", {
            segmentId: seg.id,
            entity: cleanOptional(data.questionId, 16),
          });
          break;
        }
        case "human_gate_approved": {
          let seg: UiTimelineSegment | null = stage?.lane === "human" ? stage : null;
          if (seg) {
            closeSegment(seg, ts, "ok", "подтверждено");
            stage = null;
          } else {
            seg = makeSegment("human", "подтверждение", previous, { status: "ok", statusLabel: "подтверждено" });
            seg.endedAt = ts;
          }
          pushEvent(cached, summary, "human", "ok", { segmentId: seg.id });
          break;
        }
        default: {
          pushEvent(cached, summary, "run", "info", { segmentId: runSeg.id });
          break;
        }
      }
      prevTs = ts;
    }

    const lastTs = info.events.at(-1)?.ts ?? null;
    const endTs = info.finishedAt ?? info.updatedAt ?? lastTs ?? startedAt;
    if (terminal || !info.active) {
      if (stage) {
        const status: SegmentStatus = info.status === "paused" ? "wait" : "wait";
        closeStage(endTs, status, info.status === "stopped" ? "остановлен" : "прервано");
      }
      if (taskSeg) {
        closeSegment(taskSeg, endTs, "wait", "не завершена");
        taskSeg = null;
      }
      closeSegment(runSeg, endTs, runSegmentStatus(info.status), runStatusLabel(info.status));
    } else {
      runSeg.status = runSegmentStatus(info.status);
      runSeg.statusLabel = runStatusLabel(info.status);
      runSeg.endedAt = null;
    }

    let current: UiTimelineCurrent | null = null;
    if (info.active && !terminal) {
      if (stage && stage.endedAt === null) {
        current = {
          lane: stage.lane,
          role: stage.role,
          label: stage.label,
          statusLabel: stage.statusLabel,
          since: stage.startedAt,
          segmentId: stage.id,
        };
      } else if (info.status === "paused") {
        const pause = normalizePause(runJson.pause);
        current = {
          lane: "human",
          role: "human",
          label: "пауза",
          statusLabel: pauseStatusLabel(pause?.reason),
          since: info.updatedAt ?? lastTs,
          segmentId: null,
        };
      } else {
        const phase = asString(runJson.phase);
        const step = isRecord(runJson.currentStep) ? runJson.currentStep : null;
        const stepKey = step ? asString(step.key) ?? "" : "";
        const since = (step ? asIso(step.startedAt) : null) ?? info.updatedAt ?? lastTs;
        if (phase === "PREPARING") {
          current = { lane: "prepare", role: "runtime", label: "подготовка", statusLabel: "идёт", since, segmentId: null };
        } else if (phase === "WORKING" || phase === "FIXING") {
          current = {
            lane: "code",
            role: "worker",
            label: phase === "FIXING" ? "исправление" : "работа",
            statusLabel: "идёт",
            since,
            segmentId: null,
          };
        } else if (phase === "VERIFYING") {
          current = { lane: "verify", role: "runtime", label: "проверки", statusLabel: "идут", since, segmentId: null };
        } else if (phase === "REVIEWING") {
          if (stepKey.startsWith("security:")) {
            current = { lane: "security", role: "security", label: "безопасность", statusLabel: "идёт", since, segmentId: null };
          } else {
            current = { lane: "review", role: "reviewer", label: "ревью", statusLabel: "идёт", since, segmentId: null };
          }
        } else if (phase === "MERGING") {
          current = { lane: "merge", role: "runtime", label: "вливание", statusLabel: "идёт", since, segmentId: null };
        } else {
          current = {
            lane: "run",
            role: "runtime",
            label: "запуск",
            statusLabel: runStatusLabel(info.status),
            since: info.startedAt,
            segmentId: runSeg.id,
          };
        }
      }
    }

    const includeSecurity = info.taskTier === "T2" || timelineEvents.some((event) => event.lane === "security") || segments.some((segment) => segment.lane === "security");
    const lanes: UiTimelineLane[] = LANE_ORDER.filter((lane) => lane !== "security" || includeSecurity).map((lane) => ({
      id: lane,
      title: LANE_META[lane].title,
      role: LANE_META[lane].role,
    }));

    const participated = new Set<EventRole>();
    for (const event of timelineEvents) if (event.role) participated.add(event.role);
    for (const segment of segments) participated.add(segment.role);
    if (current) participated.add(current.role);
    const roles: UiTimelineRole[] = ROLE_ORDER.map((role) => {
      let status: RoleActivityStatus = "idle";
      let statusLabel = "простаивает";
      if (info.active && !terminal && current) {
        if (current.role === role) {
          if (current.lane === "human") {
            status = "waiting";
            statusLabel = "ждёт";
          } else {
            status = "working";
            statusLabel = "работает";
          }
        } else if (role === "security" && !includeSecurity) {
          status = "asleep";
          statusLabel = "спит";
        } else {
          status = "idle";
          statusLabel = "простаивает";
        }
      } else if (role === "security" && !includeSecurity) {
        status = "asleep";
        statusLabel = "спит";
      } else if (participated.has(role)) {
        status = "done";
        statusLabel = "готово";
      }
      return { id: role, name: ROLE_NAMES[role], status, statusLabel };
    });

    const attemptsFromEvents = info.events.reduce((max, event) => {
      if (event.type !== "attempt_started") return max;
      const value = asFiniteNumber(event.data.attempt);
      return value !== null && value > max ? value : max;
    }, 0);
    const roundsFromEvents = info.events.reduce((max, event) => {
      if (event.type !== "review_started" && event.type !== "review_verdict") return max;
      const value = asFiniteNumber(event.data.round);
      return value !== null && value > max ? value : max;
    }, 0);
    const usageRaw = isRecord(runJson.usage) ? runJson.usage : {};
    const rawLastError = asString(runJson.lastError);
    const run: UiTimelineRun = {
      id: info.id,
      sprint: info.sprint,
      taskId: info.taskId,
      taskTitle: info.taskTitle,
      taskTier: info.taskTier,
      status: info.status,
      active: info.active,
      startedAt: info.startedAt,
      finishedAt: info.finishedAt,
      updatedAt: info.updatedAt,
      attempts: Math.max(asFiniteNumber(runJson.attempt) ?? 0, attemptsFromEvents),
      reviewRounds: Math.max(asFiniteNumber(runJson.reviewRound) ?? 0, roundsFromEvents),
      pr: findPr(info.runJson, info.events),
      commit: findCommit(info.events),
      usage: {
        tokens: asFiniteNumber(usageRaw.tokens),
        costUsd: asFiniteNumber(usageRaw.costUsd),
        usageMissing: usageRaw.usageMissing === true,
      },
      pause: normalizePause(runJson.pause),
      lastError: rawLastError ? detailText(rawLastError, 180) : null,
      warnings,
    };

    return {
      version: 1,
      generatedAt,
      run,
      lanes,
      roles,
      segments,
      events: timelineEvents,
      current,
      warnings,
    };
  }

  return { listRuns, getTimeline };
}
