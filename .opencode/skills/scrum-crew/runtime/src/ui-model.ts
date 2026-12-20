import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { agentLogName, redactText, sanitizeLine, summarizeActivity } from "./activity.ts";
import type { ActivitySummary } from "./activity.ts";
import { parseBrief } from "./schemas.ts";
import { Store } from "./store.ts";
import { completeLines, readTailText } from "./tail.ts";
import type { BoardFile, RunState, StateFile } from "./types.ts";

export type Station = "board" | "worker" | "checks" | "reviewer" | "security" | "merge" | "human" | "hub";
export type FlowStep = "prepare" | "worker" | "checks" | "review" | "security" | "merge" | "human" | "done" | "idle";
export type RoleId = "runtime" | "worker" | "reviewer" | "security";
export type RoleStatus = "working" | "idle" | "asleep" | "waiting" | "done" | "error";
export type EventRole = RoleId | "human";
export type EventTone = "neutral" | "good" | "warn" | "bad";
export type HandoffTone = "normal" | "bad" | "good" | "wait";

export interface Handoff {
  from: Station;
  to: Station;
  tone: HandoffTone;
}

export interface UiRole {
  status: RoleStatus;
  bubble: string | null;
  bubbleAt: string | null;
  detail: string;
}

export interface UiPause {
  reason: string;
  questionId: string | null;
  gates: string[];
}

export interface UiRun {
  id: string;
  active: boolean;
  status: string;
  sprint: number;
  taskId: string | null;
  taskTitle: string | null;
  taskTier: string | null;
  phase: string | null;
  attempt: number;
  reviewRound: number;
  startedAt: string | null;
  updatedAt: string;
  pause: UiPause | null;
  usage: { tokens: number | null; costUsd: number | null; usageMissing: boolean };
  processedTasks: string[];
  lastError: string | null;
}

export interface UiEvent {
  id: string;
  ts: string;
  type: string;
  task: string | null;
  role: EventRole | null;
  tone: EventTone;
  text: string;
  handoff: Handoff | null;
  celebrate: boolean;
}

export interface UiStage {
  flowStep: FlowStep;
  wait: boolean;
  waitText: string | null;
}

export interface UiPlanningTask {
  id: string;
  title: string;
  status: string;
  role: string | null;
  brief: string;
  dependsOn: string[];
}

export interface UiPlanning {
  sprint: number;
  phase: string | null;
  counts: Record<string, number>;
  tasks: UiPlanningTask[];
  nextStep: string;
}

export interface UiSnapshot {
  version: 1;
  generatedAt: string;
  project: string;
  mode: "live" | "last" | "empty";
  state: { phase: string | null; sprint: number | null; stop: boolean };
  run: UiRun | null;
  planning: UiPlanning | null;
  roles: Record<RoleId, UiRole>;
  stage: UiStage;
  activity: ActivitySummary;
  events: UiEvent[];
  warnings: string[];
}

export interface RawEvent {
  ts: string;
  run?: string | null;
  task?: string | null;
  type: string;
  data?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isSafeSegment(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) && !value.includes("..");
}

function sanitizeGates(value: unknown): string[] {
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
  const rawQuestion = asString(value.questionId);
  const questionId = rawQuestion ? sanitizeLine(rawQuestion, 16) : null;
  return { reason, questionId: questionId || null, gates: sanitizeGates(value.gates) };
}

function pauseWaitText(pause: UiPause): string {
  switch (pause.reason) {
    case "question":
      return pause.questionId ? `Ждёт ответа на вопрос ${pause.questionId}` : "Ждёт ответа на вопрос";
    case "human_gate":
      return pause.gates.length > 0
        ? `Нужно подтверждение: ${pause.gates.join(", ")}`
        : "Нужно подтверждение человека";
    case "budget":
      return "Пауза: достигнут порог бюджета";
    case "attempts":
      return "Пауза: закончились попытки";
    case "review_rounds":
      return "Пауза: закончились раунды ревью";
    case "ci_red":
      return "Пауза: CI не прошёл";
    case "ci_pending":
      return "Пауза: CI ещё не завершился";
    case "task_timeout":
      return "Пауза: задача превысила лимит времени";
    case "error":
      return "Пауза: ошибка цикла";
    case "stopped":
      return "Запуск остановлен";
    default:
      return "Пауза: нужно решение человека";
  }
}

function limitReasonText(value: unknown): string {
  switch (asString(value)) {
    case "attempts":
      return "попытки";
    case "review_rounds":
      return "раунды ревью";
    case "ci_red":
      return "CI";
    case "task_timeout":
      return "время задачи";
    case "budget":
      return "бюджет";
    default:
      return "нужно решение";
  }
}

type EventSummary = Omit<UiEvent, "id">;

function makeEvent(
  record: RawEvent,
  role: EventRole | null,
  tone: EventTone,
  text: string,
  handoff: Handoff | null = null,
  celebrate = false,
): EventSummary {
  return {
    ts: sanitizeLine(asString(record.ts) ?? "", 40),
    type: sanitizeLine(asString(record.type) ?? "unknown", 40),
    task: asString(record.task) ? sanitizeLine(asString(record.task) ?? "", 24) : null,
    role,
    tone,
    text: sanitizeLine(text, 120),
    handoff,
    celebrate,
  };
}

export function summarizeEvent(record: RawEvent, context: { taskTier: string | null }): EventSummary {
  const data = isRecord(record.data) ? record.data : {};
  const isT2 = context.taskTier === "T2";
  const task = asString(record.task) ?? asString(data.task);
  switch (record.type) {
    case "run_started":
      return makeEvent(record, "runtime", "neutral", "цикл запущен");
    case "run_resumed":
      return makeEvent(record, "runtime", "neutral", "цикл продолжен", { from: "human", to: "hub", tone: "good" });
    case "run_finished":
      return makeEvent(record, "runtime", "neutral", "цикл завершён");
    case "run_stopped":
      return makeEvent(record, "runtime", "warn", "цикл остановлен");
    case "stop_requested":
      return makeEvent(record, "runtime", "warn", "запрошена остановка");
    case "task_picked": {
      const tier = asString(data.tier);
      const label = task ? sanitizeLine(task, 24) : "";
      const suffix = tier ? ` (${sanitizeLine(tier, 4)})` : "";
      return makeEvent(record, "runtime", "neutral", `взял задачу ${label}${suffix}`.trim(), {
        from: "board",
        to: "worker",
        tone: "normal",
      });
    }
    case "attempt_started": {
      const attempt = asFiniteNumber(data.attempt);
      return makeEvent(record, "worker", "neutral", attempt !== null ? `начал попытку ${attempt}` : "начал работу");
    }
    case "worker_finished": {
      if (data.stopped === true) return makeEvent(record, "worker", "warn", "остановлен");
      if (data.timedOut === true) return makeEvent(record, "worker", "bad", "не успел по времени");
      const exit = asFiniteNumber(data.exit);
      if (exit === 0) {
        return makeEvent(record, "worker", "good", "закончил работу", { from: "worker", to: "checks", tone: "normal" });
      }
      if (exit !== null) return makeEvent(record, "worker", "bad", `завершился с ошибкой (код ${exit})`);
      return makeEvent(record, "worker", "neutral", "завершил шаг");
    }
    case "red_probe_passed":
      return makeEvent(record, "runtime", "good", "RED-проба прошла");
    case "red_probe_failed":
      return makeEvent(record, "runtime", "bad", "RED-проба не прошла");
    case "verify_passed":
      return makeEvent(record, "runtime", "good", "проверки прошли");
    case "verify_failed":
      return makeEvent(record, "runtime", "bad", "проверки не прошли", { from: "checks", to: "worker", tone: "bad" });
    case "review_started": {
      const security = data.security === true;
      return makeEvent(
        record,
        security ? "security" : "reviewer",
        "neutral",
        security ? "начал проверку безопасности" : "начал ревью",
        security ? { from: "reviewer", to: "security", tone: "normal" } : { from: "checks", to: "reviewer", tone: "normal" },
      );
    }
    case "review_verdict": {
      const security = data.security === true;
      const role: EventRole = security ? "security" : "reviewer";
      const verdict = asString(data.verdict);
      const blocking = asFiniteNumber(data.blocking) ?? 0;
      if (verdict === "REQUEST_CHANGES") {
        return makeEvent(
          record,
          role,
          "warn",
          `вернул на доработку${blocking > 0 ? ` (${blocking})` : ""}`,
          { from: security ? "security" : "reviewer", to: "worker", tone: "bad" },
        );
      }
      if (verdict === "APPROVE") {
        const text = security ? "одобрил безопасность" : "одобрил изменения";
        let handoff: Handoff | null = null;
        if (security) handoff = { from: "security", to: "merge", tone: "normal" };
        else if (!isT2) handoff = { from: "reviewer", to: "merge", tone: "normal" };
        return makeEvent(record, role, "good", text, handoff);
      }
      return makeEvent(record, role, "neutral", "вынес вердикт");
    }
    case "pr_opened": {
      const pr = asFiniteNumber(data.pr);
      return makeEvent(record, "runtime", "good", pr !== null ? `открыл PR #${pr}` : "открыл PR");
    }
    case "pr_updated": {
      const pr = asFiniteNumber(data.pr);
      return makeEvent(record, "runtime", "neutral", pr !== null ? `обновил PR #${pr}` : "обновил PR");
    }
    case "checks_passed":
      return makeEvent(record, "runtime", "good", "CI прошёл");
    case "checks_failed":
      return makeEvent(record, "runtime", "bad", "CI не прошёл");
    case "checks_pending":
      return makeEvent(record, "runtime", "warn", "CI ещё не завершился");
    case "merged": {
      const commit = asString(data.commit);
      const short = commit ? sanitizeLine(commit, 7) : "";
      return makeEvent(record, "runtime", "good", `влил изменения${short ? ` (${short})` : ""}`);
    }
    case "task_done":
      return makeEvent(record, "runtime", "good", "задача готова", null, true);
    case "paused": {
      const pause = normalizePause(data) ?? { reason: "unknown", questionId: null, gates: [] };
      return makeEvent(record, "human", "warn", pauseWaitText(pause), { from: "hub", to: "human", tone: "wait" });
    }
    case "question_asked": {
      const questionId = asString(data.questionId);
      const id = questionId ? sanitizeLine(questionId, 16) : "";
      return makeEvent(record, "worker", "warn", id ? `задал вопрос № ${id}` : "задал вопрос", {
        from: "hub",
        to: "human",
        tone: "wait",
      });
    }
    case "question_answered":
      return makeEvent(record, "human", "good", "ответ на вопрос получен", { from: "human", to: "hub", tone: "good" });
    case "human_gate_requested": {
      const gates = sanitizeGates(data.gates);
      return makeEvent(
        record,
        "human",
        "warn",
        gates.length > 0 ? `запрошено подтверждение: ${gates.join(", ")}` : "запрошено подтверждение человека",
        { from: "hub", to: "human", tone: "wait" },
      );
    }
    case "human_gate_approved":
      return makeEvent(record, "human", "good", "подтверждение получено", { from: "human", to: "hub", tone: "good" });
    case "limit_reached":
      return makeEvent(record, "runtime", "warn", `достигнут лимит: ${limitReasonText(data.reason)}`);
    case "deferred":
      return makeEvent(record, "runtime", "warn", "задача отложена");
    case "escalated":
      return makeEvent(record, "runtime", "bad", "нужно вмешательство", { from: "hub", to: "human", tone: "wait" });
    case "budget_warning":
      return makeEvent(record, "runtime", "warn", "предупреждение по бюджету");
    case "budget_paused":
      return makeEvent(record, "runtime", "warn", "пауза: достигнут порог бюджета", { from: "hub", to: "human", tone: "wait" });
    case "cleanup_failed":
      return makeEvent(record, "runtime", "warn", "не удалось убрать рабочую копию");
    default:
      return makeEvent(record, "runtime", "neutral", sanitizeLine(record.type.replaceAll("_", " "), 40));
  }
}

function emptyRoles(): Record<RoleId, UiRole> {
  return {
    runtime: { status: "idle", bubble: null, bubbleAt: null, detail: "Диспетчер цикла" },
    worker: { status: "idle", bubble: null, bubbleAt: null, detail: "Пишет код" },
    reviewer: { status: "idle", bubble: null, bubbleAt: null, detail: "Проверяет изменения" },
    security: { status: "asleep", bubble: null, bubbleAt: null, detail: "Спит до задач T2" },
  };
}

function applyActivityBubble(role: UiRole, fallback: string, activity: ActivitySummary): void {
  if (activity.current) {
    role.bubble = `${activity.current.label} ${activity.current.target}`.replace(/\s+/g, " ").trim();
    role.bubbleAt = activity.current.ts;
  } else {
    role.bubble = fallback;
    role.bubbleAt = null;
  }
}

function deriveOffice(
  uiRun: UiRun | null,
  active: boolean,
  tier: string | null,
  stepKey: string | null,
  activity: ActivitySummary,
): { roles: Record<RoleId, UiRole>; stage: UiStage } {
  const roles = emptyRoles();
  const stage: UiStage = { flowStep: "idle", wait: false, waitText: null };
  if (!uiRun) return { roles, stage };

  roles.runtime.detail = `Запуск ${uiRun.id}`;
  roles.worker.detail = `Попытка ${uiRun.attempt}`;
  roles.reviewer.detail = `Раунд ревью ${uiRun.reviewRound}`;
  if (tier === "T2") {
    roles.security.status = "idle";
    roles.security.detail = "Проверка T2";
  }

  if (uiRun.status === "paused") {
    const pause = uiRun.pause ?? { reason: "unknown", questionId: null, gates: [] };
    if (pause.reason === "stopped") {
      roles.runtime.bubble = "Цикл остановлен";
      return { roles, stage };
    }
    const waitText = pauseWaitText(pause);
    stage.flowStep = "human";
    stage.wait = true;
    stage.waitText = waitText;
    if (pause.reason === "question") {
      roles.worker.status = "waiting";
      roles.worker.bubble = waitText;
      roles.worker.bubbleAt = null;
      roles.worker.detail = pause.questionId ? `Вопрос ${pause.questionId}` : "Ждёт ответа";
    } else if (pause.reason !== "human_gate") {
      roles.runtime.status = pause.reason === "error" ? "error" : "waiting";
      roles.runtime.bubble = waitText;
      roles.runtime.bubbleAt = null;
    }
    return { roles, stage };
  }
  if (uiRun.status === "finished") {
    roles.runtime.status = "done";
    roles.runtime.bubble = "Цикл завершён";
    stage.flowStep = "done";
    return { roles, stage };
  }
  if (uiRun.status === "stopped") {
    roles.runtime.bubble = "Цикл остановлен";
    return { roles, stage };
  }
  if (uiRun.status === "failed" || uiRun.status === "escalated") {
    roles.runtime.status = "error";
    roles.runtime.bubble = uiRun.status === "escalated" ? "Нужно вмешательство" : "Цикл завершился с ошибкой";
    return { roles, stage };
  }
  if (uiRun.status !== "running" || !active) return { roles, stage };

  switch (uiRun.phase) {
    case "PREPARING":
      roles.runtime.status = "working";
      roles.runtime.bubble = "готовит задачу и рабочую копию";
      stage.flowStep = "prepare";
      break;
    case "WORKING":
      roles.worker.status = "working";
      applyActivityBubble(roles.worker, "пишет код", activity);
      stage.flowStep = "worker";
      break;
    case "FIXING":
      roles.worker.status = "working";
      applyActivityBubble(roles.worker, "исправляет замечания", activity);
      stage.flowStep = "worker";
      break;
    case "VERIFYING":
      roles.runtime.status = "working";
      roles.runtime.bubble = "проверяет изменения и запускает тесты";
      stage.flowStep = "checks";
      break;
    case "MERGING":
      roles.runtime.status = "working";
      roles.runtime.bubble = "вливает изменения";
      stage.flowStep = "merge";
      break;
    case "REVIEWING": {
      if (stepKey?.startsWith("security:")) {
        roles.security.status = "working";
        roles.security.detail = "Проверка безопасности";
        applyActivityBubble(roles.security, "проверяет безопасность", activity);
        stage.flowStep = "security";
      } else if (stepKey?.startsWith("reviewer:")) {
        roles.reviewer.status = "working";
        applyActivityBubble(roles.reviewer, "смотрит diff и пишет ревью", activity);
        stage.flowStep = "review";
      } else {
        roles.runtime.status = "working";
        roles.runtime.bubble = "передаёт работу ревьюеру";
        stage.flowStep = "review";
      }
      break;
    }
    default:
      break;
  }
  return { roles, stage };
}

function readEvents(store: Store, run: UiRun | null, taskTier: string | null): UiEvent[] {
  if (!run) return [];
  const tail = readTailText(store.eventsPath, 65_536);
  if (!tail) return [];
  const events: UiEvent[] = [];
  for (const line of completeLines(tail.text)) {
    if (!line.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    const ts = asString(parsed.ts);
    const type = asString(parsed.type);
    if (!ts || !type) continue;
    const runId = asString(parsed.run);
    if (runId !== run.id) continue;
    const data = isRecord(parsed.data) ? parsed.data : {};
    const record: RawEvent = {
      ts,
      run: runId,
      task: asString(parsed.task),
      type,
      data,
    };
    const id = createHash("sha1").update(line).digest("hex").slice(0, 12);
    events.push({ ...summarizeEvent(record, { taskTier }), id });
    if (events.length > 10) events.shift();
  }
  return events;
}

export function buildSnapshot(rootInput: string, options: { now?: Date } = {}): UiSnapshot {
  const now = options.now ?? new Date();
  const generatedAt = now.toISOString();
  const root = resolve(rootInput);
  const project = sanitizeLine(basename(root), 40) || "project";
  const store = new Store(root);
  const warnings: string[] = [];

  let state: StateFile | null = null;
  try {
    state = store.readState();
  } catch {
    state = null;
  }
  if (!state) {
    if (!existsSync(store.statePath)) {
      warnings.push("Нет данных .scrum. Запустите crew-loop init или crew-loop run.");
    } else {
      warnings.push("Не удалось прочитать state.json — возможно, он обновляется.");
    }
  }

  let board: BoardFile | null = null;
  if (existsSync(store.boardPath)) {
    try {
      board = store.readBoard();
    } catch {
      board = null;
      warnings.push("Не удалось прочитать board.json — возможно, он обновляется.");
    }
  }

  const candidates: { id: string; active: boolean }[] = [];
  if (state?.active_run && isSafeSegment(state.active_run)) candidates.push({ id: state.active_run, active: true });
  if (state?.last_run && isSafeSegment(state.last_run)) candidates.push({ id: state.last_run, active: false });
  try {
    const latest = store.latestRunId();
    if (latest && isSafeSegment(latest)) candidates.push({ id: latest, active: false });
  } catch {
    // ignore run discovery errors; the empty/last state is still useful
  }

  let rawRun: RunState | null = null;
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    try {
      const parsed: unknown = store.readRunState(candidate.id, { allowEscapingWorktree: true });
      if (!isRecord(parsed) || typeof parsed.id !== "string" || parsed.id !== candidate.id) {
        if (candidate.active) {
          warnings.push("Файл активного запуска повреждён или не совпадает с его id — возможно, он обновляется.");
        }
        continue;
      }
      rawRun = parsed as unknown as RunState;
      break;
    } catch {
      if (candidate.active) {
        warnings.push("Не удалось прочитать данные активного запуска — возможно, они обновляются.");
      }
    }
  }

  const raw = rawRun ? (rawRun as unknown as Record<string, unknown>) : null;
  const rawTaskId = raw ? asString(raw.taskId) : null;
  const sprint = raw && typeof raw.sprint === "number" && Number.isInteger(raw.sprint) && raw.sprint > 0
    ? raw.sprint
    : state?.sprint ?? 1;

  let taskTier: string | null = null;
  if (rawTaskId && isSafeSegment(rawTaskId)) {
    try {
      taskTier = parseBrief(readFileSync(join(store.taskDir(sprint, rawTaskId), "brief.md"), "utf8")).tier;
    } catch {
      taskTier = null;
    }
  }

  let taskTitle: string | null = null;
  if (board && rawTaskId) {
    const found = board.tasks.find((task) => task.id === rawTaskId);
    if (found) taskTitle = sanitizeLine(found.title, 80);
  }

  const active = Boolean(rawRun && state?.active_run && rawRun.id === state.active_run);
  const rawWorktree = raw ? asString(raw.worktree) : null;
  let uiRun: UiRun | null = null;
  if (raw && rawRun) {
    const rawStatus = asString(raw.status);
    const status = rawStatus && ["running", "paused", "stopped", "finished", "escalated", "failed"].includes(rawStatus)
      ? rawStatus
      : "failed";
    const rawPause = normalizePause(raw.pause);
    const pause = rawPause ?? (status === "paused" ? { reason: "unknown", questionId: null, gates: [] } : null);
    const usage = isRecord(raw.usage) ? raw.usage : {};
    const processed = Array.isArray(raw.processedTasks)
      ? raw.processedTasks.filter((item): item is string => typeof item === "string").map((item) => sanitizeLine(item, 24)).slice(0, 30)
      : [];
    const lastErrorRaw = asString(raw.lastError);
    uiRun = {
      id: sanitizeLine(asString(raw.id) ?? rawRun.id, 80),
      active,
      status,
      sprint,
      taskId: rawTaskId ? sanitizeLine(rawTaskId, 24) : null,
      taskTitle,
      taskTier,
      phase: asString(raw.phase) ? sanitizeLine(asString(raw.phase) ?? "", 20) : null,
      attempt: asFiniteNumber(raw.attempt) ?? 0,
      reviewRound: asFiniteNumber(raw.reviewRound) ?? 0,
      startedAt: asString(raw.taskStartedAt) ?? asString(raw.createdAt),
      updatedAt: asString(raw.updatedAt) ?? generatedAt,
      pause,
      usage: {
        tokens: asFiniteNumber(usage.tokens),
        costUsd: asFiniteNumber(usage.costUsd),
        usageMissing: usage.usageMissing === true,
      },
      processedTasks: processed,
      lastError: lastErrorRaw ? redactText(lastErrorRaw, { worktree: rawWorktree, root, maxLength: 180 }) || null : null,
    };
  }

  const step = raw && isRecord(raw.currentStep)
    ? {
        key: asString(raw.currentStep.key) ?? "",
        startedAt: asString(raw.currentStep.startedAt),
      }
    : null;

  let activity: ActivitySummary = { available: false, current: null, recent: [] };
  const rawRunId = rawRun && typeof rawRun.id === "string" && isSafeSegment(rawRun.id) ? rawRun.id : null;
  const canReadLog = Boolean(
    uiRun &&
      raw &&
      rawRunId &&
      active &&
      raw.status === "running" &&
      rawTaskId &&
      isSafeSegment(rawTaskId) &&
      step &&
      step.key &&
      (step.key.startsWith("worker:") || step.key.startsWith("reviewer:") || step.key.startsWith("security:")),
  );
  if (canReadLog && raw && rawRunId && step && rawTaskId) {
    const logPath = join(store.runLogDir(rawRunId, rawTaskId), `${agentLogName(step.key)}.stdout.jsonl`);
    const tail = readTailText(logPath, 65_536);
    const startedMs = step.startedAt ? Date.parse(step.startedAt) : Number.NaN;
    const fresh = tail !== null && (!Number.isFinite(startedMs) || tail.mtimeMs >= startedMs - 2000);
    if (tail && fresh) {
      activity = summarizeActivity(tail.text, step.startedAt ?? uiRun?.updatedAt ?? generatedAt, {
        worktree: rawWorktree,
        root,
      });
    }
  }

  const { roles, stage } = deriveOffice(uiRun, active, taskTier, step?.key ?? null, activity);
  const events = readEvents(store, uiRun, taskTier);

  let planning: UiPlanning | null = null;
  if (!uiRun && board) {
    const planningStatuses = new Set([
      "ready",
      "claimed",
      "in_progress",
      "changes_requested",
      "in_review",
      "approved",
      "merging",
      "blocked",
    ]);
    const candidateTasks = board.tasks.filter((task) => planningStatuses.has(task.status));
    const sprint =
      state?.sprint ??
      candidateTasks.reduce((max, task) => Math.max(max, task.sprint), 0) ??
      null;
    if (sprint !== null && sprint > 0) {
      const tasks = candidateTasks.filter((task) => task.sprint === sprint);
      if (tasks.length > 0) {
        const counts: Record<string, number> = {};
        const plannedTasks: UiPlanningTask[] = [];
        for (const task of tasks) {
          const status = sanitizeLine(task.status, 24) || "ready";
          counts[status] = (counts[status] ?? 0) + 1;
          let role: string | null = null;
          try {
            const briefPath = store.resolveBoardBrief(task);
            if (existsSync(briefPath)) role = parseBrief(readFileSync(briefPath, "utf8")).role ?? null;
          } catch {
            role = null;
          }
          plannedTasks.push({
            id: sanitizeLine(task.id, 32),
            title: sanitizeLine(task.title, 80),
            status,
            role: role ? sanitizeLine(role, 32) : null,
            brief: redactText(task.brief, { root, maxLength: 120 }),
            dependsOn: (task.depends_on ?? []).map((dep) => sanitizeLine(dep, 32)).slice(0, 10),
          });
        }
        const activeCount = tasks.filter((task) =>
          ["claimed", "in_progress", "changes_requested", "in_review", "approved", "merging"].includes(task.status),
        ).length;
        const nextStep =
          activeCount > 0
            ? `Проверьте активные задачи (${activeCount}) и запустите crew-loop run --sprint ${sprint}`
            : `Запустите crew-loop run --sprint ${sprint}`;
        planning = {
          sprint,
          phase: state?.phase ? sanitizeLine(state.phase, 24) : null,
          counts,
          tasks: plannedTasks.slice(0, 100),
          nextStep,
        };
      }
    }
  }

  return {
    version: 1,
    generatedAt,
    project,
    mode: uiRun ? (active ? "live" : "last") : "empty",
    state: {
      phase: state?.phase ? sanitizeLine(state.phase, 24) : null,
      sprint: state?.sprint ?? uiRun?.sprint ?? null,
      stop: state?.stop === true,
    },
    run: uiRun,
    planning,
    roles,
    stage,
    activity,
    events,
    warnings,
  };
}
