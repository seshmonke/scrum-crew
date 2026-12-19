const SVG_NS = "http://www.w3.org/2000/svg";
const ROW_HEIGHT = 50;
const AXIS_HEIGHT = 34;
const PAD_LEFT = 18;
const PAD_RIGHT = 190;
const MIN_WIDTH = 640;
const MIN_BAR_PX = 5;
const MAX_PX_PER_MS = 0.2;
const POLL_INDEX_MS = 5000;
const POLL_RUN_MS = 1000;
const NICE_STEPS = [
  1000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 900000,
  1800000, 3600000, 7200000, 21600000, 43200000, 86400000,
];

const MARK_GLYPH = { start: "○", ok: "●", fail: "×", return: "↩", wait: "‖", info: "·" };
const MARK_LABEL = { start: "старт", ok: "успех", fail: "ошибка", return: "возврат", wait: "ожидание", info: "событие" };
const ROLE_NAME = { runtime: "Runtime", worker: "Worker", reviewer: "Reviewer", security: "Security", human: "Человек" };
const ROLE_GLYPH = { working: "●", waiting: "‖", idle: "○", asleep: "—", done: "✓" };
const RUN_STATUS = {
  running: "идёт",
  paused: "пауза",
  stopped: "остановлен",
  finished: "завершён",
  escalated: "нужно вмешательство",
  failed: "ошибка",
  unknown: "неизвестно",
};

const $ = (id) => document.getElementById(id);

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

function formatDateTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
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

function svgEl(tag, attrs = {}, text = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (text !== null) node.textContent = text;
  return node;
}

function runStatusText(status) {
  return RUN_STATUS[status] || "неизвестно";
}

function runOptionLabel(run) {
  const parts = [];
  if (run.startedAt) parts.push(formatDateTime(run.startedAt));
  else parts.push(run.id);
  if (typeof run.sprint === "number") parts.push(`спринт ${run.sprint}`);
  if (run.taskId) parts.push(`задача ${run.taskId}${run.taskTitle ? ` — ${run.taskTitle}` : ""}`);
  parts.push(runStatusText(run.status));
  if (run.active) parts.push("активен");
  return parts.join(" · ");
}

function chooseStep(durationMs, pxPerMs) {
  const target = Math.max(64 / pxPerMs, durationMs / 8);
  for (const step of NICE_STEPS) {
    if (step >= target) return step;
  }
  return Math.ceil(target / 86400000) * 86400000;
}

function tickLabel(ms, step) {
  if (step < 60000) return formatClockSeconds(ms);
  return formatClock(ms);
}

export function createTimelineView() {
  const els = {
    run: $("timeline-run"),
    zoomOut: $("timeline-zoom-out"),
    zoomIn: $("timeline-zoom-in"),
    fit: $("timeline-fit"),
    now: $("timeline-now"),
    banner: $("timeline-banner"),
    bannerTime: $("timeline-banner-time"),
    summary: $("timeline-summary"),
    roles: $("timeline-roles"),
    empty: $("timeline-empty"),
    emptyCmd: $("timeline-empty-cmd"),
    workbench: $("timeline-workbench"),
    laneLabels: $("timeline-lane-labels"),
    scroll: $("timeline-scroll"),
    svg: $("timeline-svg"),
    card: $("timeline-card"),
    cardEyebrow: $("timeline-card-eyebrow"),
    cardTitle: $("timeline-card-title"),
    cardStatus: $("timeline-card-status"),
    cardFacts: $("timeline-card-facts"),
    cardDetail: $("timeline-card-detail"),
    cardEvents: $("timeline-card-events"),
    cardClose: $("timeline-card-close"),
  };

  let active = false;
  let index = null;
  let selectedRunId = null;
  let timeline = null;
  let selected = null;
  let lastTrigger = null;
  let requestSeq = 0;
  let zoomMode = "fit";
  let manualPxPerMs = null;
  let following = true;
  let resetScrollNext = false;
  let lastScale = null;
  let failures = 0;
  let lastOkAt = null;
  let indexTimer = null;
  let runTimer = null;
  let fetchingIndex = false;
  let resizeTimer = null;

  function addFact(dl, term, value) {
    if (value === null || value === undefined || value === "") return;
    const dt = document.createElement("dt");
    dt.textContent = term;
    const dd = document.createElement("dd");
    dd.textContent = value;
    dl.append(dt, dd);
  }

  function laneTitle(laneId) {
    return timeline?.lanes.find((lane) => lane.id === laneId)?.title || laneId;
  }

  function renderRunSelect() {
    const runs = index?.runs || [];
    els.run.replaceChildren();
    if (runs.length === 0) {
      els.run.disabled = true;
      return;
    }
    els.run.disabled = false;
    for (const run of runs) {
      const option = document.createElement("option");
      option.value = run.id;
      option.textContent = runOptionLabel(run);
      option.selected = run.id === selectedRunId;
      els.run.append(option);
    }
    if (selectedRunId) els.run.value = selectedRunId;
  }

  function renderSummary() {
    els.summary.replaceChildren();
    if (!timeline) return;
    const run = timeline.run;
    const chips = [];
    const addChip = (text, tone = "") => {
      if (!text) return;
      const chip = document.createElement("span");
      chip.className = `tl-chip${tone ? ` tl-chip--${tone}` : ""}`;
      chip.textContent = text;
      chips.push(chip);
    };
    addChip(runStatusText(run.status), run.status === "failed" || run.status === "escalated" ? "bad" : run.status === "paused" ? "wait" : "");
    if (typeof run.sprint === "number") addChip(`спринт ${run.sprint}`);
    if (run.taskId) addChip(`задача ${run.taskId}${run.taskTitle ? ` — ${run.taskTitle}` : ""}`);
    if (run.taskTier) addChip(run.taskTier);
    const startMs = parseTime(run.startedAt);
    const endMs = parseTime(run.finishedAt) ?? (run.active ? parseTime(timeline.generatedAt) : parseTime(run.updatedAt));
    if (startMs !== null && endMs !== null) addChip(formatDuration((endMs - startMs) / 1000));
    if (run.attempts > 0) addChip(`попыток: ${run.attempts}`);
    if (run.reviewRounds > 0) addChip(`раундов ревью: ${run.reviewRounds}`);
    if (run.pr !== null) addChip(`PR #${run.pr}`);
    if (run.commit) addChip(`коммит ${run.commit}`);
    const usage = formatUsage(run.usage);
    if (usage) addChip(usage);
    els.summary.append(...chips);
    if (timeline.warnings.length > 0) {
      const warning = document.createElement("p");
      warning.className = "tl-summary-warning";
      warning.textContent = timeline.warnings.join(" · ");
      els.summary.append(warning);
    }
  }

  function renderRoles() {
    els.roles.replaceChildren();
    if (!timeline) return;
    for (const role of timeline.roles) {
      const item = document.createElement("span");
      item.className = "tl-role";
      item.dataset.status = role.status;
      const glyph = document.createElement("b");
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = ROLE_GLYPH[role.status] || "○";
      const name = document.createElement("span");
      name.className = "tl-role-name";
      name.textContent = role.name;
      const status = document.createElement("span");
      status.className = "tl-role-status";
      status.textContent = role.statusLabel;
      item.append(glyph, name, status);
      els.roles.append(item);
    }
  }

  function renderLaneLabels() {
    els.laneLabels.replaceChildren();
    if (!timeline) return;
    const spacer = document.createElement("div");
    spacer.className = "tl-axis-spacer";
    els.laneLabels.append(spacer);
    for (const lane of timeline.lanes) {
      const row = document.createElement("div");
      row.className = "tl-lane-label";
      row.dataset.lane = lane.id;
      const title = document.createElement("span");
      title.className = "tl-lane-title";
      title.textContent = lane.title;
      const role = document.createElement("span");
      role.className = "tl-lane-role";
      role.textContent = ROLE_NAME[lane.role] || lane.role;
      row.append(title, role);
      els.laneLabels.append(row);
    }
  }

  function computeRange() {
    const nowMs = parseTime(timeline.generatedAt) ?? Date.now();
    let min = Infinity;
    let max = -Infinity;
    const take = (value) => {
      if (value === null || !Number.isFinite(value)) return;
      if (value < min) min = value;
      if (value > max) max = value;
    };
    take(parseTime(timeline.run.startedAt));
    take(parseTime(timeline.run.finishedAt));
    for (const event of timeline.events) take(parseTime(event.ts));
    for (const segment of timeline.segments) {
      const start = parseTime(segment.startedAt);
      take(start);
      const end = segment.endedAt ? parseTime(segment.endedAt) : timeline.current ? nowMs : start;
      take(end);
    }
    if (timeline.current) take(nowMs);
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      min = nowMs - 1000;
      max = nowMs;
    }
    if (max <= min) max = min + 1000;
    return { min, max, nowMs };
  }

  function applySelectionClasses() {
    for (const node of els.svg.querySelectorAll(".tl-segment, .tl-event")) {
      const kind = node.getAttribute("data-kind");
      const id = node.getAttribute("data-id");
      node.classList.toggle("is-selected", Boolean(selected && selected.kind === kind && selected.id === id));
    }
  }

  function bindActivate(node, kind, id) {
    const activate = (event) => {
      if (event.type === "keydown") {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
      }
      selected = { kind, id };
      lastTrigger = node;
      applySelectionClasses();
      renderCard();
    };
    node.addEventListener("click", activate);
    node.addEventListener("keydown", activate);
  }

  function fitPxFor(duration, viewportWidth) {
    const width = Math.max(MIN_WIDTH, viewportWidth);
    return (width - PAD_LEFT - PAD_RIGHT) / duration;
  }

  function renderBoard() {
    if (!timeline) return;
    const focused = document.activeElement;
    const focusedKind = focused && focused.getAttribute ? focused.getAttribute("data-kind") : null;
    const focusedId = focused && focused.getAttribute ? focused.getAttribute("data-id") : null;
    renderLaneLabels();
    const svg = els.svg;
    svg.replaceChildren();
    const laneIndex = new Map(timeline.lanes.map((lane, idx) => [lane.id, idx]));
    const { min, max, nowMs } = computeRange();
    const duration = max - min || 1000;
    const viewportWidth = els.scroll.clientWidth || 860;
    const available = Math.max(MIN_WIDTH, viewportWidth) - PAD_LEFT - PAD_RIGHT;
    const fitPx = fitPxFor(duration, viewportWidth);
    const pxPerMs = zoomMode === "fit"
      ? fitPx
      : Math.min(Math.max(manualPxPerMs ?? fitPx, fitPx), MAX_PX_PER_MS);
    lastScale = { min, max, pxPerMs, fitPx };
    const plotWidth = Math.max(MIN_WIDTH, viewportWidth, PAD_LEFT + PAD_RIGHT + duration * pxPerMs);
    const totalHeight = AXIS_HEIGHT + timeline.lanes.length * ROW_HEIGHT + 8;
    svg.setAttribute("width", String(Math.round(plotWidth)));
    svg.setAttribute("height", String(Math.round(totalHeight)));
    svg.setAttribute("viewBox", `0 0 ${Math.round(plotWidth)} ${Math.round(totalHeight)}`);
    const xFor = (ms) => PAD_LEFT + (ms - min) * pxPerMs;
    const rowTop = (idx) => AXIS_HEIGHT + idx * ROW_HEIGHT;
    const centerY = (idx) => rowTop(idx) + 26;

    const defs = svgEl("defs");
    const pattern = svgEl("pattern", {
      id: "tl-hatch",
      width: 6,
      height: 6,
      patternUnits: "userSpaceOnUse",
      patternTransform: "rotate(45)",
    });
    pattern.append(svgEl("line", { x1: 0, y1: 0, x2: 0, y2: 6, class: "tl-hatch-line" }));
    defs.append(pattern);
    svg.append(defs);

    const step = chooseStep(duration, pxPerMs);
    const firstTick = Math.ceil(min / step) * step;
    for (let tick = firstTick; tick <= max; tick += step) {
      const x = xFor(tick);
      svg.append(svgEl("line", { x1: x, y1: AXIS_HEIGHT - 8, x2: x, y2: totalHeight - 4, class: "tl-tick-line" }));
      svg.append(svgEl("text", { x, y: 16, "text-anchor": "middle", class: "tl-tick-label" }, tickLabel(tick, step)));
    }
    for (let i = 0; i <= timeline.lanes.length; i += 1) {
      svg.append(svgEl("line", { x1: 0, y1: AXIS_HEIGHT + i * ROW_HEIGHT, x2: plotWidth, y2: AXIS_HEIGHT + i * ROW_HEIGHT, class: "tl-lane-line" }));
    }

    const execSegments = timeline.segments
      .filter((segment) => laneIndex.has(segment.lane) && segment.lane !== "run" && segment.lane !== "task")
      .map((segment, order) => ({ segment, order, startMs: parseTime(segment.startedAt) }))
      .filter((item) => item.startMs !== null)
      .sort((a, b) => a.startMs - b.startMs || a.order - b.order);
    for (let i = 1; i < execSegments.length; i += 1) {
      const prev = execSegments[i - 1];
      const cur = execSegments[i];
      const prevEnd = parseTime(prev.segment.endedAt) ?? (timeline.current ? nowMs : prev.startMs);
      const x1 = xFor(prevEnd);
      const y1 = centerY(laneIndex.get(prev.segment.lane));
      const x2 = xFor(cur.startMs);
      const y2 = centerY(laneIndex.get(cur.segment.lane));
      if (Math.abs(y1 - y2) < 0.5 && Math.abs(x1 - x2) < 2) continue;
      const midX = Math.max(x1, x2);
      const d = Math.abs(y1 - y2) < 0.5
        ? `M ${x1} ${y1} H ${x2}`
        : `M ${x1} ${y1} H ${midX} V ${y2} H ${x2}`;
      svg.append(svgEl("path", { d, class: "tl-connector" }));
    }

    for (const segment of timeline.segments) {
      const idx = laneIndex.get(segment.lane);
      if (idx === undefined) continue;
      const startMs = parseTime(segment.startedAt);
      if (startMs === null) continue;
      const endMs = segment.endedAt ? parseTime(segment.endedAt) ?? startMs : timeline.current ? nowMs : startMs;
      const x1 = xFor(startMs);
      const x2 = Math.max(xFor(endMs), x1 + MIN_BAR_PX);
      const top = rowTop(idx);
      const barY = top + 20;
      const group = svgEl("g", {
        class: `tl-segment${selected?.kind === "segment" && selected.id === segment.id ? " is-selected" : ""}`,
        "data-kind": "segment",
        "data-id": segment.id,
        tabindex: "0",
        role: "button",
        "aria-label": `${laneTitle(segment.lane)}: ${segment.label}, ${segment.statusLabel}, ${formatClockSeconds(segment.startedAt)}`,
      });
      group.append(svgEl("rect", { x: x1, y: top + 16, width: Math.max(x2 - x1, 14), height: 22, class: "tl-hit" }));
      group.append(svgEl("rect", { x: x1, y: barY, width: x2 - x1, height: 12, rx: 1.5, class: `tl-bar tl-bar--${segment.status}` }));
      group.append(svgEl("text", { x: x1 + 2, y: barY - 4, class: "tl-seg-label" }, segment.label));
      bindActivate(group, "segment", segment.id);
      svg.append(group);
    }

    for (const event of timeline.events) {
      const idx = laneIndex.get(event.lane);
      if (idx === undefined) continue;
      const ts = parseTime(event.ts);
      if (ts === null) continue;
      const x = xFor(ts);
      const y = centerY(idx);
      const group = svgEl("g", {
        class: `tl-event tl-event--${event.mark}${selected?.kind === "event" && selected.id === event.id ? " is-selected" : ""}`,
        "data-kind": "event",
        "data-id": event.id,
        tabindex: "0",
        role: "button",
        "aria-label": `${event.text}, ${laneTitle(event.lane)}, ${formatClockSeconds(event.ts)}`,
      });
      group.append(svgEl("circle", { cx: x, cy: y, r: 10, class: "tl-hit" }));
      group.append(svgEl("circle", { cx: x, cy: y, r: 7, class: "tl-event-halo" }));
      group.append(svgEl("text", { x, y: y + 1, "text-anchor": "middle", "dominant-baseline": "central", class: "tl-event-mark" }, MARK_GLYPH[event.mark] || "·"));
      bindActivate(group, "event", event.id);
      svg.append(group);
    }

    if (timeline.current) {
      const idx = laneIndex.get(timeline.current.lane);
      if (idx !== undefined) {
        const x = xFor(nowMs);
        const y = centerY(idx);
        svg.append(svgEl("line", { x1: x, y1: AXIS_HEIGHT - 8, x2: x, y2: totalHeight - 4, class: "tl-now-line" }));
        const label = `сейчас · ${ROLE_NAME[timeline.current.role] || timeline.current.role} · ${timeline.current.label}`;
        const group = svgEl("g", { class: "tl-current", role: "img", "aria-label": label });
        group.append(svgEl("circle", { cx: x, cy: y, r: 9, class: "tl-current-marker" }));
        group.append(svgEl("text", { x, y: y + 1, "text-anchor": "middle", "dominant-baseline": "central", class: "tl-current-glyph" }, "■"));
        const estimated = label.length * 6.4;
        const placeLeft = x + 14 + estimated > plotWidth - 6;
        group.append(
          svgEl(
            "text",
            {
              x: placeLeft ? x - 14 : x + 14,
              y: y + 4,
              "text-anchor": placeLeft ? "end" : "start",
              class: "tl-now-label",
            },
            label,
          ),
        );
        svg.append(group);
      }
    }

    const wasReset = resetScrollNext;
    resetScrollNext = false;
    if (timeline.current && following) {
      els.scroll.scrollLeft = els.scroll.scrollWidth;
    } else if (wasReset) {
      els.scroll.scrollLeft = 0;
    }
    if (focusedKind && focusedId && selected && selected.kind === focusedKind && selected.id === focusedId) {
      const nextFocus = svg.querySelector(`[data-kind="${focusedKind}"][data-id="${focusedId}"]`);
      if (nextFocus && typeof nextFocus.focus === "function") nextFocus.focus({ preventScroll: true });
    }
    updateControls();
  }

  function updateControls() {
    if (!timeline) {
      els.zoomIn.disabled = true;
      els.zoomOut.disabled = true;
      els.fit.disabled = true;
      els.now.hidden = true;
      return;
    }
    const { min, max } = computeRange();
    const duration = max - min || 1000;
    const viewportWidth = els.scroll.clientWidth || 860;
    const fitPx = fitPxFor(duration, viewportWidth);
    const currentPx = zoomMode === "fit"
      ? fitPx
      : Math.min(Math.max(manualPxPerMs ?? fitPx, fitPx), MAX_PX_PER_MS);
    els.zoomOut.disabled = currentPx <= fitPx * 1.001;
    els.zoomIn.disabled = currentPx >= MAX_PX_PER_MS * 0.999;
    els.fit.disabled = zoomMode === "fit";
    els.now.hidden = !(timeline.current && !following);
  }

  function zoomBy(factor) {
    if (!timeline) return;
    const range = computeRange();
    const duration = range.max - range.min || 1000;
    const viewportWidth = els.scroll.clientWidth || 860;
    const fitPx = fitPxFor(duration, viewportWidth);
    const oldPx = lastScale?.pxPerMs ?? fitPx;
    const centerTime = range.min + (els.scroll.scrollLeft + els.scroll.clientWidth / 2 - PAD_LEFT) / oldPx;
    const nextPx = Math.min(Math.max(oldPx * factor, fitPx), MAX_PX_PER_MS);
    if (nextPx <= fitPx * 1.001) {
      zoomMode = "fit";
      manualPxPerMs = null;
      following = Boolean(timeline.current);
    } else {
      zoomMode = "manual";
      manualPxPerMs = nextPx;
      following = false;
    }
    renderBoard();
    const newPx = lastScale?.pxPerMs ?? nextPx;
    els.scroll.scrollLeft = Math.max(0, PAD_LEFT + (centerTime - range.min) * newPx - els.scroll.clientWidth / 2);
    updateControls();
  }

  function fitView() {
    if (!timeline) return;
    zoomMode = "fit";
    manualPxPerMs = null;
    following = Boolean(timeline.current);
    resetScrollNext = true;
    renderBoard();
    if (timeline.current && following) {
      els.scroll.scrollLeft = els.scroll.scrollWidth;
      updateControls();
    }
  }

  function jumpToNow() {
    if (!timeline?.current) return;
    following = true;
    els.scroll.scrollLeft = els.scroll.scrollWidth;
    updateControls();
  }

  function closeCard() {
    if (els.card.hidden) return;
    selected = null;
    els.card.hidden = true;
    els.workbench.classList.remove("has-card");
    applySelectionClasses();
    if (lastTrigger && typeof lastTrigger.focus === "function") {
      lastTrigger.focus({ preventScroll: true });
    }
    lastTrigger = null;
  }

  function renderCard() {
    if (!selected || !timeline) {
      els.card.hidden = true;
      els.workbench.classList.remove("has-card");
      return;
    }
    els.cardFacts.replaceChildren();
    els.cardDetail.hidden = true;
    els.cardEvents.replaceChildren();
    els.cardEvents.hidden = true;
    if (selected.kind === "event") {
      const event = timeline.events.find((item) => item.id === selected.id);
      if (!event) {
        closeCard();
        return;
      }
      els.cardEyebrow.textContent = `${laneTitle(event.lane)} · ${ROLE_NAME[event.role] || event.role || "—"}`;
      els.cardTitle.textContent = event.text;
      els.cardStatus.textContent = MARK_LABEL[event.mark] || "событие";
      addFact(els.cardFacts, "Время", formatDateTime(event.ts));
      addFact(els.cardFacts, "Роль", ROLE_NAME[event.role] || event.role || "—");
      addFact(els.cardFacts, "Сущность", event.entity);
      addFact(els.cardFacts, "Тип", event.type);
      if (event.detail) {
        els.cardDetail.hidden = false;
        els.cardDetail.textContent = event.detail;
      }
    } else {
      const segment = timeline.segments.find((item) => item.id === selected.id);
      if (!segment) {
        closeCard();
        return;
      }
      const startMs = parseTime(segment.startedAt);
      const endMs = segment.endedAt ? parseTime(segment.endedAt) : parseTime(timeline.generatedAt);
      els.cardEyebrow.textContent = `${laneTitle(segment.lane)} · ${ROLE_NAME[segment.role] || segment.role}`;
      els.cardTitle.textContent = segment.label;
      els.cardStatus.textContent = segment.statusLabel;
      addFact(els.cardFacts, "Начало", formatDateTime(segment.startedAt));
      if (segment.endedAt) addFact(els.cardFacts, "Конец", formatDateTime(segment.endedAt));
      else addFact(els.cardFacts, "Конец", "идёт сейчас");
      if (startMs !== null && endMs !== null) addFact(els.cardFacts, "Длительность", formatDuration((endMs - startMs) / 1000));
      addFact(els.cardFacts, "Роль", ROLE_NAME[segment.role] || segment.role);
      addFact(els.cardFacts, "Сущность", segment.entity);
      if (segment.detail) {
        els.cardDetail.hidden = false;
        els.cardDetail.textContent = segment.detail;
      }
      const linked = (segment.eventIds || [])
        .map((id) => timeline.events.find((event) => event.id === id))
        .filter(Boolean);
      if (linked.length > 0) {
        els.cardEvents.hidden = false;
        for (const event of linked) {
          const li = document.createElement("li");
          const mark = document.createElement("span");
          mark.className = "tl-card-event-mark";
          mark.setAttribute("aria-hidden", "true");
          mark.textContent = MARK_GLYPH[event.mark] || "·";
          const time = document.createElement("span");
          time.className = "tl-card-event-time";
          time.textContent = formatClockSeconds(event.ts);
          const text = document.createElement("span");
          text.textContent = event.text;
          li.append(mark, time, text);
          els.cardEvents.append(li);
        }
      }
    }
    els.card.hidden = false;
    els.workbench.classList.add("has-card");
  }

  function renderAll() {
    const runs = index?.runs || [];
    if (runs.length === 0) {
      timeline = null;
      els.empty.hidden = false;
      els.emptyCmd.textContent = "crew-loop run --sprint 1";
      els.workbench.hidden = true;
      els.card.hidden = true;
      els.summary.replaceChildren();
      els.roles.replaceChildren();
      els.laneLabels.replaceChildren();
      els.svg.replaceChildren();
      updateControls();
      return;
    }
    els.empty.hidden = true;
    if (!timeline) {
      els.summary.replaceChildren();
      els.roles.replaceChildren();
      els.laneLabels.replaceChildren();
      els.svg.replaceChildren();
      els.workbench.hidden = true;
      els.card.hidden = true;
      updateControls();
      return;
    }
    els.workbench.hidden = false;
    renderSummary();
    renderRoles();
    renderBoard();
    renderCard();
  }

  function noteFailure() {
    failures += 1;
    if (failures >= 2) {
      els.banner.hidden = false;
      els.bannerTime.textContent = lastOkAt ? formatClockSeconds(lastOkAt) : "—";
    }
  }

  async function fetchJson(url) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    try {
      const response = await fetch(url, {
        cache: "no-store",
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error(`http ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  function resetViewForNewRun(data) {
    zoomMode = "fit";
    manualPxPerMs = null;
    following = Boolean(data?.current);
    resetScrollNext = true;
    selected = null;
    lastTrigger = null;
    els.card.hidden = true;
    els.workbench.classList.remove("has-card");
  }

  async function loadTimeline(runId, options = {}) {
    const seq = ++requestSeq;
    try {
      const data = await fetchJson(`/api/history?run=${encodeURIComponent(runId)}`);
      if (seq !== requestSeq || selectedRunId !== runId) return false;
      if (!data || data.version !== 1 || !data.run || !Array.isArray(data.segments)) throw new Error("invalid timeline");
      const sameRun = timeline?.run?.id === data.run.id && !options.resetView;
      if (!sameRun) resetViewForNewRun(data);
      timeline = data;
      failures = 0;
      lastOkAt = new Date();
      els.banner.hidden = true;
      renderAll();
      return true;
    } catch {
      noteFailure();
      return false;
    }
  }

  async function refreshIndex(options = {}) {
    if (fetchingIndex) return false;
    fetchingIndex = true;
    try {
      const data = await fetchJson("/api/history");
      if (!data || data.version !== 1 || !Array.isArray(data.runs)) throw new Error("invalid history");
      index = data;
      failures = 0;
      lastOkAt = new Date();
      els.banner.hidden = true;
      const hadSelection = Boolean(selectedRunId && index.runs.some((run) => run.id === selectedRunId));
      let target = hadSelection ? selectedRunId : null;
      if (!target) {
        const activeRun = index.runs.find((run) => run.active);
        target = (activeRun ?? index.runs[0])?.id ?? null;
      }
      const changed = target !== selectedRunId;
      if (changed) {
        selectedRunId = target;
        resetViewForNewRun(null);
        renderCard();
      }
      renderRunSelect();
      const targetRun = target ? index.runs.find((run) => run.id === target) : null;
      const stale = Boolean(timeline && targetRun && (timeline.run.status !== targetRun.status || timeline.run.active !== targetRun.active));
      if (target && (changed || options.initial || !timeline || timeline.run?.id !== target || stale)) {
        await loadTimeline(target, {
          resetView: changed || options.initial || timeline?.run?.id !== target,
        });
      } else if (!target) {
        timeline = null;
        selected = null;
        renderAll();
      } else if (timeline) {
        renderSummary();
        renderRoles();
        updateControls();
      }
      return true;
    } catch {
      noteFailure();
      return false;
    } finally {
      fetchingIndex = false;
    }
  }

  async function pollIndex() {
    if (!active || document.hidden) return;
    await refreshIndex();
    scheduleRun();
    scheduleIndex();
  }

  function scheduleIndex() {
    if (indexTimer !== null) clearTimeout(indexTimer);
    indexTimer = null;
    if (!active || document.hidden) return;
    const delay = failures > 0 ? Math.min(15000, POLL_INDEX_MS * 2 ** Math.min(failures - 1, 2)) : POLL_INDEX_MS;
    indexTimer = setTimeout(() => {
      indexTimer = null;
      void pollIndex();
    }, delay);
  }

  async function pollRun() {
    runTimer = null;
    if (!active || document.hidden) return;
    const runId = selectedRunId;
    const info = runId ? index?.runs.find((run) => run.id === runId) : null;
    if (runId && info?.active) {
      await loadTimeline(runId);
    }
    scheduleRun();
  }

  function scheduleRun() {
    if (runTimer !== null) clearTimeout(runTimer);
    runTimer = null;
    if (!active || document.hidden) return;
    const info = selectedRunId ? index?.runs.find((run) => run.id === selectedRunId) : null;
    if (!info?.active) return;
    const delay = failures > 0 ? Math.min(5000, POLL_RUN_MS * 2 ** Math.min(failures - 1, 3)) : POLL_RUN_MS;
    runTimer = setTimeout(() => {
      void pollRun();
    }, delay);
  }

  async function resume() {
    await refreshIndex({ initial: true });
    scheduleRun();
    scheduleIndex();
  }

  els.run.addEventListener("change", () => {
    const next = els.run.value;
    if (!next || next === selectedRunId) return;
    selectedRunId = next;
    timeline = null;
    resetViewForNewRun(null);
    renderCard();
    renderAll();
    void loadTimeline(next, { resetView: true });
  });

  els.scroll.addEventListener("scroll", () => {
    if (!timeline) return;
    const atRight = els.scroll.scrollLeft + els.scroll.clientWidth >= els.scroll.scrollWidth - 24;
    following = atRight;
    updateControls();
  });
  els.zoomIn.addEventListener("click", () => zoomBy(1.6));
  els.zoomOut.addEventListener("click", () => zoomBy(1 / 1.6));
  els.fit.addEventListener("click", fitView);
  els.now.addEventListener("click", jumpToNow);
  els.cardClose.addEventListener("click", closeCard);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !els.card.hidden) closeCard();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (indexTimer !== null) clearTimeout(indexTimer);
      if (runTimer !== null) clearTimeout(runTimer);
      indexTimer = null;
      runTimer = null;
      return;
    }
    if (active) void resume();
  });

  window.addEventListener("resize", () => {
    if (resizeTimer !== null) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      if (active && timeline) renderBoard();
    }, 120);
  });

  function activate() {
    if (active) return;
    active = true;
    void resume();
  }

  function deactivate() {
    active = false;
    if (indexTimer !== null) clearTimeout(indexTimer);
    if (runTimer !== null) clearTimeout(runTimer);
    indexTimer = null;
    runTimer = null;
  }

  return { activate, deactivate, refresh: () => refreshIndex({ initial: true }) };
}
