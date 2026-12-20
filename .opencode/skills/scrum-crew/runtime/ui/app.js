import { createScene } from "./scene.js";
import { createTimelineView } from "./timeline.js";

const POLL_MS = 500;
const MAX_FEED = 6;
const BOT_ROLES = ["worker", "reviewer", "security", "runtime"];

const PHASE_LABEL = {
  PREPARING: "подготовка",
  WORKING: "работа",
  FIXING: "доработка",
  VERIFYING: "проверки",
  REVIEWING: "ревью",
  MERGING: "выпуск",
};

const ROLE_META = {
  worker: { name: "Worker", eyebrow: "Пишет код" },
  reviewer: { name: "Reviewer", eyebrow: "Проверяет изменения" },
  security: { name: "Security", eyebrow: "Проверяет T2" },
  runtime: { name: "Runtime", eyebrow: "Диспетчер цикла" },
  human: { name: "Вы", eyebrow: "Человек" },
};

const $ = (id) => document.getElementById(id);

const els = {
  projectName: $("project-name"),
  statusPill: $("status-pill"),
  statusText: $("status-text"),
  timer: $("timer"),
  metaSprint: $("meta-sprint"),
  metaTask: $("meta-task"),
  metaAttempt: $("meta-attempt"),
  metaRound: $("meta-round"),
  metaUsage: $("meta-usage"),
  emptyCard: $("empty-card"),
  emptyTitle: $("empty-title"),
  emptyText: $("empty-text"),
  emptyCmd: $("empty-cmd"),
  planningList: $("planning-list"),
  connectionBanner: $("connection-banner"),
  connectionTime: $("connection-time"),
  inspector: $("inspector"),
  inspectorEyebrow: $("inspector-eyebrow"),
  inspectorTitle: $("inspector-title"),
  inspectorStatus: $("inspector-status"),
  inspectorFacts: $("inspector-facts"),
  inspectorActionsWrap: $("inspector-actions-wrap"),
  inspectorActions: $("inspector-actions"),
  inspectorErrorWrap: $("inspector-error-wrap"),
  inspectorError: $("inspector-error"),
  inspectorNote: $("inspector-note"),
  inspectorClose: $("inspector-close"),
  feed: $("feed"),
  feedCount: $("feed-count"),
  feedEmpty: $("feed-empty"),
  liveRegion: $("live-region"),
  tabs: Array.from(document.querySelectorAll(".view-tab")),
  panelOffice: $("panel-office"),
  panelTimeline: $("panel-timeline"),
};

const canvas = $("office-canvas");
const roleCards = new Map();
for (const card of document.querySelectorAll(".role-card")) {
  roleCards.set(card.dataset.role, card);
  card.addEventListener("click", () => onRoleActivated(card.dataset.role));
}

const bubbles = new Map();
for (const bubble of document.querySelectorAll(".bubble")) {
  bubbles.set(bubble.dataset.bubble, bubble);
}

let currentSnapshot = null;
let selectedRole = null;
let lastTrigger = null;
let lastFeedKey = "";
let lastFeedIds = new Set();
let lastAnnounceKey = "";

const scene = createScene(canvas, {
  onSelectRole(role) {
    onRoleActivated(role);
  },
});

const timelineView = createTimelineView();
let activeView = location.hash === "#timeline" ? "timeline" : "office";

function syncView() {
  for (const tab of els.tabs) {
    const active = tab.dataset.view === activeView;
    tab.setAttribute("aria-selected", active ? "true" : "false");
    tab.tabIndex = active ? 0 : -1;
  }
  els.panelOffice.hidden = activeView !== "office";
  els.panelTimeline.hidden = activeView !== "timeline";
  scene.setActive(activeView === "office");
  if (activeView === "timeline") {
    timelineView.activate();
  } else {
    timelineView.deactivate();
    if (currentSnapshot) render(currentSnapshot, { resync: true });
  }
}

function setView(view, options = {}) {
  const next = view === "timeline" ? "timeline" : "office";
  if (next === activeView && !options.force) return;
  activeView = next;
  if (!options.fromHash) {
    const nextHash = next === "timeline" ? "#timeline" : "#office";
    if (location.hash !== nextHash) history.replaceState(null, "", nextHash);
  }
  syncView();
}

for (const tab of els.tabs) {
  tab.addEventListener("click", () => setView(tab.dataset.view));
  tab.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
    const target =
      event.key === "Home"
        ? els.tabs[0]
        : event.key === "End"
          ? els.tabs[els.tabs.length - 1]
          : els.tabs.find((item) => item !== tab);
    if (!target || !target.dataset.view) return;
    event.preventDefault();
    setView(target.dataset.view);
    target.focus();
  });
}

window.addEventListener("hashchange", () => {
  setView(location.hash === "#timeline" ? "timeline" : "office", { fromHash: true });
});

/* ---------- Formatting helpers ---------- */

function parseTime(iso) {
  const value = Date.parse(iso ?? "");
  return Number.isFinite(value) ? value : null;
}

function formatClock(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "--:--";
  return date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

function formatClockSeconds(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  return date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function relativeAge(iso, now = Date.now()) {
  const value = parseTime(iso);
  if (value === null) return "";
  const seconds = Math.max(0, Math.round((now - value) / 1000));
  if (seconds < 5) return "только что";
  if (seconds < 60) return `${seconds} с назад`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} мин назад`;
  const hours = Math.floor(minutes / 60);
  return `${hours} ч назад`;
}

function waitedText(iso, now = Date.now()) {
  const value = parseTime(iso);
  if (value === null) return "";
  const seconds = Math.max(0, Math.round((now - value) / 1000));
  if (seconds < 5) return "только что";
  if (seconds < 60) return `${seconds} с`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} мин`;
  const hours = Math.floor(minutes / 60);
  return `${hours} ч ${minutes % 60} мин`;
}

function formatUsage(usage) {
  if (!usage) return null;
  const parts = [];
  if (typeof usage.tokens === "number") {
    const formatted = usage.tokens >= 10000
      ? `${(usage.tokens / 1000).toFixed(usage.tokens >= 100000 ? 0 : 1).replace(".", ",")}k`
      : new Intl.NumberFormat("ru-RU").format(usage.tokens);
    parts.push(`${formatted} токенов`);
  }
  if (typeof usage.costUsd === "number") {
    const digits = usage.costUsd > 0 && usage.costUsd < 0.01 ? 4 : 2;
    parts.push(`$${usage.costUsd.toFixed(digits)}`);
  }
  if (parts.length === 0) return usage.usageMissing ? "расход неизвестен" : null;
  return parts.join(" · ");
}

function botStateLabel(roleId, status) {
  if (status === "idle" && roleId === "security") return "на связи";
  return {
    working: "работает",
    idle: "свободен",
    asleep: "спит",
    waiting: "ждёт",
    done: "готово",
    error: "ошибка",
  }[status] || "свободен";
}

function humanState(snapshot) {
  const run = snapshot.run;
  if (!snapshot || snapshot.mode === "empty" || !run) {
    return { status: "idle", label: "наблюдаете" };
  }
  if (snapshot.stage.wait) return { status: "waiting", label: "ждёте решения" };
  if (run.status === "paused") return { status: "idle", label: "пауза" };
  if (run.status === "finished") return { status: "idle", label: "свободны" };
  if (run.status === "stopped") return { status: "idle", label: "цикл остановлен" };
  if (run.status === "failed" || run.status === "escalated") return { status: "error", label: "нужно решение" };
  return { status: "idle", label: "наблюдаете" };
}

function statusInfo(snapshot) {
  const run = snapshot.run;
  if (!run && snapshot.planning) {
    return { tone: "idle", text: `планирование · ${snapshot.planning.counts.ready ?? 0} ready` };
  }
  if (!run) return { tone: "idle", text: "цикл не запущен" };
  if (run.status === "running") {
    if (snapshot.mode !== "live") return { tone: "idle", text: "цикл не запущен" };
    return { tone: "good", text: `идёт · ${PHASE_LABEL[run.phase] ?? "работа"}` };
  }
  if (run.status === "paused") {
    const waiting = ["question", "human_gate", "budget", "attempts", "review_rounds", "ci_red", "task_timeout", "error"];
    if (run.pause && waiting.includes(run.pause.reason)) return { tone: "warn", text: "ждёт вас" };
    return { tone: "warn", text: "на паузе" };
  }
  if (run.status === "finished") return { tone: "idle", text: "завершено" };
  if (run.status === "stopped") return { tone: "warn", text: "остановлено" };
  if (run.status === "escalated") return { tone: "bad", text: "нужно вмешательство" };
  if (run.status === "failed") return { tone: "bad", text: "ошибка" };
  return { tone: "idle", text: "цикл не запущен" };
}

/* ---------- Render ---------- */

function renderHeader(snapshot) {
  const run = snapshot.run;
  els.projectName.textContent = snapshot.project;
  const info = statusInfo(snapshot);
  els.statusPill.dataset.tone = info.tone;
  els.statusText.textContent = info.text;

  const sprint = run?.sprint ?? snapshot.state.sprint;
  if (typeof sprint === "number") {
    els.metaSprint.hidden = false;
    els.metaSprint.textContent = `Спринт ${String(sprint).padStart(2, "0")}`;
  } else {
    els.metaSprint.hidden = true;
  }

  if (run?.taskId) {
    els.metaTask.hidden = false;
    els.metaTask.textContent = `Задача ${run.taskId}${run.taskTitle ? ` — ${run.taskTitle}` : ""}`;
    els.metaTask.title = els.metaTask.textContent;
  } else {
    els.metaTask.hidden = true;
  }

  if (run && run.attempt > 0) {
    els.metaAttempt.hidden = false;
    els.metaAttempt.textContent = `попытка ${run.attempt}`;
  } else {
    els.metaAttempt.hidden = true;
  }

  if (run && run.reviewRound > 0) {
    els.metaRound.hidden = false;
    els.metaRound.textContent = `ревью ${run.reviewRound}`;
  } else {
    els.metaRound.hidden = true;
  }

  const usageText = formatUsage(run?.usage);
  if (usageText) {
    els.metaUsage.hidden = false;
    els.metaUsage.textContent = usageText;
  } else {
    els.metaUsage.hidden = true;
  }

  const taskBadge = run?.taskTier === "T2";
  if (taskBadge && run?.taskId) {
    els.metaTask.dataset.tone = "warn";
    els.metaTask.textContent += " · T2";
  } else if (els.metaTask.dataset.tone) {
    delete els.metaTask.dataset.tone;
  }

  els.timer.hidden = !run?.startedAt;
  updateClock();
}

function renderRoleCards(snapshot) {
  for (const roleId of BOT_ROLES) {
    const card = roleCards.get(roleId);
    if (!card) continue;
    const role = snapshot.roles[roleId];
    const label = botStateLabel(roleId, role.status);
    card.dataset.status = role.status;
    card.title = role.detail || ROLE_META[roleId].eyebrow;
    const stateEl = card.querySelector(".role-state");
    if (stateEl) stateEl.textContent = label;
    const name = ROLE_META[roleId].name;
    card.setAttribute("aria-label", `${name} — ${label}. Открыть карточку`);
    card.setAttribute("aria-pressed", selectedRole === roleId ? "true" : "false");
  }
  const humanCard = roleCards.get("human");
  if (humanCard) {
    const human = humanState(snapshot);
    humanCard.dataset.status = human.status;
    const stateEl = humanCard.querySelector(".role-state");
    if (stateEl) stateEl.textContent = human.label;
    humanCard.setAttribute("aria-label", `Вы — ${human.label}. Открыть карточку`);
    humanCard.setAttribute("aria-pressed", selectedRole === "human" ? "true" : "false");
  }
}

function setBubble(roleId, text, options = {}) {
  const bubble = bubbles.get(roleId);
  if (!bubble) return;
  if (!text) {
    bubble.hidden = true;
    bubble.dataset.at = "";
    bubble.dataset.kind = "";
    return;
  }
  bubble.hidden = false;
  bubble.dataset.tone = options.tone || "default";
  bubble.dataset.at = options.at || "";
  bubble.dataset.kind = options.kind || "";
  const textEl = bubble.querySelector(".bubble-text");
  const ageEl = bubble.querySelector(".bubble-age");
  if (textEl) textEl.textContent = text;
  if (ageEl) ageEl.textContent = "";
}

function updateBubbleAges(now = Date.now()) {
  for (const bubble of bubbles.values()) {
    if (bubble.hidden) continue;
    const ageEl = bubble.querySelector(".bubble-age");
    if (!ageEl) continue;
    const at = bubble.dataset.at;
    if (!at) {
      ageEl.textContent = "";
      continue;
    }
    if (bubble.dataset.kind === "wait") {
      const waited = waitedText(at, now);
      ageEl.textContent = waited === "только что" ? "ждёт" : `ждёт ${waited}`;
    } else {
      ageEl.textContent = relativeAge(at, now);
    }
  }
}

function renderBubbles(snapshot) {
  for (const roleId of BOT_ROLES) {
    const role = snapshot.roles[roleId];
    if (!role || !role.bubble || role.status === "asleep" || snapshot.mode === "empty") {
      setBubble(roleId, null);
      continue;
    }
    let tone = "default";
    if (role.status === "waiting") tone = "wait";
    else if (role.status === "error") tone = "bad";
    else if (role.status === "done") tone = "good";
    setBubble(roleId, role.bubble, {
      tone,
      at: role.bubbleAt || "",
      kind: role.bubbleAt ? "action" : "",
    });
  }
  if (snapshot.stage.wait && snapshot.stage.waitText) {
    setBubble("human", snapshot.stage.waitText, {
      tone: "wait",
      at: snapshot.run?.updatedAt || "",
      kind: "wait",
    });
  } else {
    setBubble("human", null);
  }
  updateBubbleAges();
}

function feedEmptyText(snapshot) {
  if (snapshot.mode === "empty") return "События появятся, когда цикл начнёт работу.";
  if (snapshot.mode === "last") return "В последнем запуске ещё нет событий.";
  return "Событий пока нет — цикл только начался.";
}

function renderFeed(snapshot) {
  const events = snapshot.events || [];
  const items = events.slice(-MAX_FEED);
  const key = `${snapshot.mode}|${items.map((event) => `${event.id}:${event.tone}:${event.text}`).join("|")}`;
  els.feedEmpty.hidden = items.length > 0;
  els.feedEmpty.textContent = feedEmptyText(snapshot);
  els.feedCount.textContent = items.length > 0 ? `в ленте: ${items.length}` : "";
  if (key === lastFeedKey) return;

  const previousIds = lastFeedIds;
  const nextIds = new Set(items.map((event) => event.id));
  els.feed.replaceChildren();
  for (const event of items) {
    const li = document.createElement("li");
    li.className = "feed-item";
    li.dataset.tone = event.tone || "neutral";
    if (previousIds.size > 0 && !previousIds.has(event.id)) li.classList.add("is-new");

    const time = document.createElement("span");
    time.className = "feed-time";
    time.textContent = formatClock(event.ts);
    time.title = event.ts || "";

    const dot = document.createElement("span");
    dot.className = "feed-dot";
    dot.setAttribute("aria-hidden", "true");

    const text = document.createElement("span");
    text.className = "feed-text";
    text.textContent = event.text;

    li.append(time, dot, text);
    els.feed.append(li);
  }
  lastFeedKey = key;
  lastFeedIds = nextIds;
}

function renderPlanningList(planning) {
  els.planningList.replaceChildren();
  if (!planning || !Array.isArray(planning.tasks) || planning.tasks.length === 0) {
    els.planningList.hidden = true;
    return;
  }
  els.planningList.hidden = false;
  for (const task of planning.tasks) {
    const item = document.createElement("li");
    item.className = "planning-item";
    const status = document.createElement("span");
    status.className = "planning-status";
    status.textContent = task.status;
    const title = document.createElement("span");
    title.className = "planning-title";
    title.textContent = `${task.id} — ${task.title}`;
    const role = document.createElement("span");
    role.className = "planning-role";
    role.textContent = task.role || "роль не указана";
    const link = document.createElement("a");
    link.href = `/api/brief?sprint=${encodeURIComponent(String(planning.sprint))}&task=${encodeURIComponent(task.id)}`;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "brief.md";
    item.append(status, title, role, link);
    els.planningList.append(item);
  }
}

function renderEmpty(snapshot) {
  if (snapshot.mode !== "empty") {
    els.emptyCard.hidden = true;
    return;
  }
  els.emptyCard.hidden = false;
  const hasState = snapshot.state.phase !== null;
  const warning = snapshot.warnings?.[0] || "";
  const planning = snapshot.planning;
  if (planning) {
    const sprint = String(planning.sprint).padStart(2, "0");
    els.emptyTitle.textContent = `Планирование · Sprint ${sprint}`;
    els.emptyText.textContent = `${planning.nextStep}. Задач: ${planning.tasks.length}.`;
    els.emptyCmd.textContent = `crew-loop run --sprint ${planning.sprint}`;
    renderPlanningList(planning);
    return;
  }
  renderPlanningList(null);
  els.emptyTitle.textContent = "Офис пока пуст";
  if (!hasState && /init/i.test(warning)) {
    els.emptyText.textContent = "Здесь появится работа команды. Сначала подготовьте проект, затем запустите цикл.";
    els.emptyCmd.textContent = "crew-loop init";
  } else if (hasState) {
    els.emptyText.textContent = "Цикл ещё не запускался. Запустите его в терминале — офис оживёт сам.";
    const sprint = snapshot.state.sprint ?? 1;
    els.emptyCmd.textContent = `crew-loop run --sprint ${sprint}`;
  } else {
    els.emptyText.textContent = "Не удалось прочитать данные .scrum — возможно, они обновляются. Загляните в файлы .scrum.";
    els.emptyCmd.textContent = "crew-loop status";
  }
}

function formatTask(run) {
  if (!run?.taskId) return "—";
  return `${run.taskId}${run.taskTitle ? ` — ${run.taskTitle}` : ""}`;
}

function addFact(term, value) {
  if (value === null || value === undefined || value === "") return;
  const dt = document.createElement("dt");
  dt.textContent = term;
  const dd = document.createElement("dd");
  dd.textContent = value;
  els.inspectorFacts.append(dt, dd);
}

function appendCodeLine(container, text) {
  const code = document.createElement("code");
  code.textContent = text;
  container.append(code);
}

function fillHumanNote(snapshot) {
  const note = els.inspectorNote;
  note.replaceChildren();
  const run = snapshot.run;
  if (!run || !snapshot.stage.wait) {
    note.hidden = true;
    return;
  }
  const pause = run.pause || { reason: "unknown", questionId: null, gates: [] };
  const appendLine = (text) => {
    const p = document.createElement("span");
    p.textContent = text;
    note.append(p);
  };
  note.hidden = false;
  switch (pause.reason) {
    case "question":
      appendLine("Ответьте на вопрос в терминале — цикл продолжится сам:");
      appendCodeLine(note, `crew-loop answer ${pause.questionId || "<id>"} --text "ваш ответ"`);
      break;
    case "human_gate":
      appendLine("Подтвердите гейты в терминале:");
      appendCodeLine(note, `crew-loop approve ${run.taskId || "<задача>"}`);
      break;
    case "budget":
      appendLine("Проверьте бюджет и продолжите цикл:");
      appendCodeLine(note, "crew-loop resume");
      break;
    case "attempts":
    case "review_rounds":
    case "ci_red":
    case "task_timeout":
      appendLine("Разберитесь с причиной паузы и продолжите цикл:");
      appendCodeLine(note, "crew-loop resume");
      break;
    case "error":
      appendLine("Исправьте причину ошибки и продолжите цикл:");
      appendCodeLine(note, "crew-loop resume");
      break;
    default:
      appendLine("Проверьте состояние запуска в терминале:");
      appendCodeLine(note, "crew-loop status");
      break;
  }
}

function renderInspector(snapshot) {
  if (!selectedRole || !snapshot) return;
  const meta = ROLE_META[selectedRole];
  els.inspectorEyebrow.textContent = meta.eyebrow;
  els.inspectorTitle.textContent = meta.name;
  els.inspectorFacts.replaceChildren();
  els.inspectorActions.replaceChildren();
  els.inspectorNote.replaceChildren();
  els.inspectorNote.hidden = true;
  els.inspectorActionsWrap.hidden = true;
  els.inspectorErrorWrap.hidden = true;

  const run = snapshot.run;

  if (selectedRole === "human") {
    const human = humanState(snapshot);
    let statusLine = human.label;
    if (snapshot.stage.wait && snapshot.stage.waitText) statusLine = snapshot.stage.waitText;
    els.inspectorStatus.textContent = statusLine;
    if (run) {
      addFact("Запуск", run.id);
      addFact("Задача", formatTask(run));
      addFact("Этап", PHASE_LABEL[run.phase] || run.phase || "—");
      if (snapshot.stage.wait) addFact("Ожидание", waitedText(run.updatedAt));
      if (run.lastError) {
        els.inspectorErrorWrap.hidden = false;
        els.inspectorError.textContent = run.lastError;
      }
    } else if (snapshot.state.phase) {
      addFact("Фаза проекта", snapshot.state.phase);
      addFact("Спринт", snapshot.state.sprint ? String(snapshot.state.sprint) : "—");
    }
    fillHumanNote(snapshot);
    return;
  }

  const role = snapshot.roles[selectedRole];
  if (!role) return;
  const stateLabel = botStateLabel(selectedRole, role.status);
  els.inspectorStatus.textContent = [stateLabel, role.bubble].filter(Boolean).join(" · ");
  if (selectedRole === "security") addFact("Режим", role.detail);
  if (run) {
    addFact("Задача", formatTask(run));
    addFact("Этап", PHASE_LABEL[run.phase] || run.phase || "—");
    if (run.attempt > 0) addFact("Попытка", String(run.attempt));
    if (run.reviewRound > 0) addFact("Раунд ревью", String(run.reviewRound));
    addFact("Запуск", run.id);
  }

  const recent = snapshot.activity?.recent || [];
  if (selectedRole !== "runtime" && role.status === "working" && recent.length > 0) {
    els.inspectorActionsWrap.hidden = false;
    for (const action of recent) {
      const li = document.createElement("li");
      li.dataset.ok = action.ok ? "true" : "false";
      const mark = document.createElement("span");
      mark.className = "action-mark";
      mark.textContent = action.ok ? "✓" : "✗";
      mark.setAttribute("aria-label", action.ok ? "успешно" : "ошибка");
      const text = document.createElement("span");
      text.textContent = `${action.label} ${action.target}`.replace(/\s+/g, " ").trim();
      const time = document.createElement("span");
      time.className = "action-time";
      time.textContent = formatClockSeconds(action.ts);
      li.append(mark, text, time);
      els.inspectorActions.append(li);
    }
  }

  if (run?.lastError) {
    els.inspectorErrorWrap.hidden = false;
    els.inspectorError.textContent = run.lastError;
  }
}

function updateClock() {
  const snapshot = currentSnapshot;
  const run = snapshot?.run;
  if (!run || !run.startedAt) {
    els.timer.hidden = true;
    return;
  }
  const start = parseTime(run.startedAt);
  if (start === null) {
    els.timer.hidden = true;
    return;
  }
  let end = Date.now();
  if (!(run.active && run.status === "running")) {
    const updated = parseTime(run.updatedAt);
    if (updated !== null) end = updated;
  }
  els.timer.hidden = false;
  els.timer.textContent = formatDuration((end - start) / 1000);
  els.timer.title = "Время задачи";
  updateBubbleAges();
}

function announce(snapshot) {
  const parts = [];
  for (const roleId of BOT_ROLES) {
    const role = snapshot.roles[roleId];
    if (role.status === "working" && role.bubble) {
      parts.push(`${ROLE_META[roleId].name}: ${role.bubble}`);
    }
  }
  if (snapshot.stage.wait && snapshot.stage.waitText) parts.push(snapshot.stage.waitText);
  const key = [
    snapshot.mode,
    snapshot.run?.status,
    snapshot.run?.phase,
    snapshot.stage.flowStep,
    snapshot.stage.waitText,
    ...BOT_ROLES.map((roleId) => `${snapshot.roles[roleId].status}:${snapshot.roles[roleId].bubble}`),
  ].join("|");
  if (key === lastAnnounceKey) return;
  lastAnnounceKey = key;
  const fallback = snapshot.mode === "empty" ? "Цикл не запущен." : statusInfo(snapshot).text;
  els.liveRegion.textContent = parts.length > 0 ? parts.join(". ") : fallback;
}

function render(snapshot, options = {}) {
  currentSnapshot = snapshot;
  renderHeader(snapshot);
  if (activeView !== "office") {
    announce(snapshot);
    return;
  }
  renderRoleCards(snapshot);
  renderBubbles(snapshot);
  renderFeed(snapshot);
  renderEmpty(snapshot);
  if (options.resync) scene.resetTransitions();
  scene.setSnapshot(snapshot);
  for (const event of options.animateEvents || []) {
    scene.handleEvent(event);
  }
  if (selectedRole) renderInspector(snapshot);
  announce(snapshot);
}

/* ---------- Inspector interactions ---------- */

function onRoleActivated(role) {
  if (!ROLE_META[role]) return;
  if (selectedRole === role && !els.inspector.hidden) {
    closeInspector();
    return;
  }
  selectedRole = role;
  lastTrigger = roleCards.get(role) || null;
  els.inspector.hidden = false;
  if (currentSnapshot) {
    renderRoleCards(currentSnapshot);
    renderInspector(currentSnapshot);
  } else {
    for (const [roleId, card] of roleCards) {
      card.setAttribute("aria-pressed", selectedRole === roleId ? "true" : "false");
    }
  }
  scene.setSelected(role);
  els.inspectorClose.focus({ preventScroll: true });
}

function closeInspector() {
  if (els.inspector.hidden) return;
  selectedRole = null;
  els.inspector.hidden = true;
  scene.setSelected(null);
  if (currentSnapshot) renderRoleCards(currentSnapshot);
  if (lastTrigger && typeof lastTrigger.focus === "function") {
    lastTrigger.focus({ preventScroll: true });
  }
  lastTrigger = null;
}

els.inspectorClose.addEventListener("click", closeInspector);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !els.inspector.hidden) closeInspector();
});

/* ---------- Polling ---------- */

let failures = 0;
let lastOkAt = null;
let pollTimer = null;
let inFlight = false;
let pendingResync = false;
let seenEvents = new Set();

async function fetchSnapshot() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch("/api/snapshot", {
      cache: "no-store",
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`snapshot http ${response.status}`);
    const data = await response.json();
    if (!data || data.version !== 1 || !data.roles || !data.stage) throw new Error("invalid snapshot");
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

function scheduleNext(delayMs) {
  clearTimeout(pollTimer);
  pollTimer = null;
  if (document.hidden) return;
  const delay = delayMs ?? (failures > 0 ? Math.min(2000, 500 * 2 ** Math.min(2, failures - 1)) : POLL_MS);
  pollTimer = setTimeout(() => {
    poll(failures > 0 ? "retry" : "poll");
  }, delay);
}

async function poll(reason) {
  if (inFlight) return;
  inFlight = true;
  let nextDelay = null;
  const hadFailure = failures > 0;
  try {
    const snapshot = await fetchSnapshot();
    const resync = reason === "initial" || pendingResync || currentSnapshot === null || hadFailure;
    pendingResync = false;
    const newEvents = [];
    if (!resync && currentSnapshot) {
      for (const event of snapshot.events || []) {
        if (!seenEvents.has(event.id)) newEvents.push(event);
      }
    }
    seenEvents = new Set((snapshot.events || []).map((event) => event.id));
    failures = 0;
    lastOkAt = new Date();
    els.connectionBanner.hidden = true;
    render(snapshot, { animateEvents: resync ? [] : newEvents, resync });
    if (reason === "resync") nextDelay = 0;
  } catch {
    failures += 1;
    if (failures >= 2) {
      els.connectionBanner.hidden = false;
      els.connectionTime.textContent = lastOkAt ? formatClockSeconds(lastOkAt) : "—";
      if (!currentSnapshot) {
        els.statusPill.dataset.tone = "bad";
        els.statusText.textContent = "нет связи";
      }
    }
  } finally {
    inFlight = false;
    scheduleNext(nextDelay);
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    clearTimeout(pollTimer);
    pollTimer = null;
    pendingResync = true;
    return;
  }
  pendingResync = true;
  if (!inFlight) {
    clearTimeout(pollTimer);
    poll("resync");
  }
});

setInterval(() => {
  if (!document.hidden) updateClock();
}, 1000);

syncView();
poll("initial");
