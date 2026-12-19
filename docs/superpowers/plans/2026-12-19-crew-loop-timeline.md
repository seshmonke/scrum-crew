# Вкладка «Хронология» crew-loop ui: план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Добавить в локальный `crew-loop ui` вкладку «Хронология» с чёрно-белым полотном этапов, историей всех запусков, выбором запуска, прокруткой, зумом и карточками событий.

**Architecture:** Новый модуль `src/ui-history.ts` собирает список запусков и таймлайн выбранного запуска из `.scrum/events.jsonl` и `run.json`, кешируя разобранные события с дозаписью. `ui-server.ts` отдаёт `/api/history` и `/api/history?run=<id>`. Фронтенд получает вкладки в `index.html`, модуль `timeline.js` и стили `timeline.css`; полотно строится из DOM-элементов без Canvas и зависимостей.

**Tech Stack:** Node 26, TypeScript (type stripping), нативная библиотека Node, vanilla ES-модули, CSS.

**Spec:** `docs/superpowers/specs/2026-12-19-crew-loop-timeline-design.md`

## Global Constraints

- Node ≥ 26, только стандартная библиотека, без сборки и новых зависимостей.
- Сервер только `127.0.0.1`; фиксированный список файлов; CSP без inline, `Cache-Control: no-store`; методы кроме GET → 405, чужой Host → 421.
- Интерфейс только читает `.scrum` и ничего туда не пишет.
- В браузер и JSON не попадают промпты, размышления, сырые логи, session id, абсолютные пути, команды и код; текст очищается `sanitizeLine`/`redactText` и обрезается.
- Кеш истории ограничен последними 20 000 событиями; при обрезке — предупреждение.
- Русские подписи; чёрно-белая схема; статусы различаются формой и текстом, не только цветом; `prefers-reduced-motion` отключает анимацию.
- Вкладка «Офис» не рисуется, пока открыта «Хронология».

## Review Focus

1. Дозапись `events.jsonl` во время чтения, неполная последняя строка, обрезанный или переписанный файл — история не ломается и не дублирует события.
2. События других запусков, без `run`, неизвестные типы и одинаковые метки времени — детерминированная фильтрация и порядок отрезков.
3. Журнал больше 20 000 событий — память ограничена, есть предупреждение, последние запуски доступны.
4. Битые или отсутствующие `run.json`, `brief.md`, `board.json`, запуск без событий — ответ 200 с предупреждением, не 500.
5. Абсолютные пути, управляющие символы и длинный текст в деталях событий — вычищены до попадания в JSON и браузер.

---

### Task 1: Модель истории и полотна

**Files:**
- Create: `.opencode/skills/scrum-crew/runtime/src/ui-history.ts`
- Create: `.opencode/skills/scrum-crew/runtime/test/ui-history.test.ts`

**Interfaces:**
- Produces:
  - `type LaneId = "run" | "task" | "prepare" | "code" | "verify" | "review" | "security" | "pr" | "merge" | "human"`
  - `type TimelineMark = "start" | "ok" | "fail" | "return" | "wait" | "info"`
  - `type SegmentStatus = "running" | "ok" | "fail" | "return" | "wait" | "info"`
  - `interface UiHistoryRun { id: string; startedAt: string | null; finishedAt: string | null; sprint: number | null; taskId: string | null; taskTitle: string | null; taskTier: string | null; status: string; active: boolean; eventCount: number }`
  - `interface UiHistoryIndex { version: 1; generatedAt: string; runs: UiHistoryRun[]; warnings: string[] }`
  - `interface UiTimelineLane { id: LaneId; title: string; role: EventRole }`
  - `interface UiTimelineSegment { id: string; lane: LaneId; role: EventRole; label: string; status: SegmentStatus; statusLabel: string; startedAt: string; endedAt: string | null; entity: string | null; detail: string | null; eventIds: string[] }`
  - `interface UiTimelineEvent { id: string; ts: string; lane: LaneId; type: string; role: EventRole | null; mark: TimelineMark; text: string; entity: string | null; detail: string | null; segmentId: string | null }`
  - `interface UiTimelineCurrent { lane: LaneId; role: EventRole; label: string; statusLabel: string; since: string | null; segmentId: string | null }`
  - `interface UiTimelineRole { id: EventRole; name: string; status: "working" | "waiting" | "idle" | "asleep" | "done"; statusLabel: string }`
  - `interface UiTimelineRun { id: string; sprint: number | null; taskId: string | null; taskTitle: string | null; taskTier: string | null; status: string; active: boolean; startedAt: string | null; finishedAt: string | null; updatedAt: string | null; attempts: number; reviewRounds: number; pr: number | null; commit: string | null; usage: { tokens: number | null; costUsd: number | null; usageMissing: boolean }; pause: UiPause | null; lastError: string | null; warnings: string[] }`
  - `interface UiTimeline { version: 1; generatedAt: string; run: UiTimelineRun; lanes: UiTimelineLane[]; roles: UiTimelineRole[]; segments: UiTimelineSegment[]; events: UiTimelineEvent[]; current: UiTimelineCurrent | null; warnings: string[] }`
  - `interface UiHistoryReader { listRuns(options?: { now?: Date }): UiHistoryIndex; getTimeline(runId: string, options?: { now?: Date }): UiTimeline | null }`
  - `function createHistoryReader(rootInput: string, options?: { maxEvents?: number }): UiHistoryReader`
  - `function isSafeRunId(value: string): boolean`
- Consumes: `summarizeEvent`, `redactText`, `sanitizeLine` from `activity.ts`/`ui-model.ts`; `parseBrief` from `schemas.ts`; `Store` from `store.ts`. Reuse `EventRole`, `UiPause` from `ui-model.ts`.

**Rules:**
- Events read from `.scrum/events.jsonl`; invalid lines, other runs, events without `run` skipped; event id = sha1(line).slice(0, 12). Complete lines only; incomplete trailing line held for next read.
- Reader caches parsed events keyed by file size + mtimeMs. Growth → read from previous offset; shrink/rotation → full reparse. Keep last `maxEvents` (default 20 000); when dropped, warning `История событий обрезана: показаны последние N событий.` appears in `warnings`.
- `listRuns`: runs discovered from `runs/*/run.json` plus event run ids; metadata from `run.json`/events/board/brief; newest first; active from `state.json.active_run`; malformed files degrade with warnings, never throw.
- Lanes and titles exactly: `run` Запуск/Runtime, `task` Задача/Runtime, `prepare` Подготовка/Runtime, `code` Код/Worker, `verify` Проверки/Runtime, `review` Ревью/Reviewer, `security` Безопасность/Security, `pr` PR и CI/Runtime, `merge` Вливание/Runtime, `human` Человек/Human. Omit `security` when tier != T2 and no security events.
- Event mapping (lane, mark, statusLabel, entity):
  - `run_started` run/start «идёт»; `run_resumed` run/start «продолжен»; `run_finished` run/ok «завершён»; `run_stopped` run/fail «остановлен»; `stop_requested` run/wait «остановка запрошена»; `limit_reached` run/wait «лимит»; `escalated` run/fail «нужно вмешательство»; `budget_warning` run/wait «бюджет»; `budget_paused` run/wait «пауза по бюджету»; `cleanup_failed` run/fail «ошибка очистки».
  - `task_picked` task/start, entity task id (+tier); `task_done` task/ok «готово»; `deferred` task/wait «отложена».
  - `attempt_started` code/start, label «попытка N» or «исправление N» when `data.phase === "FIXING"`, entity attempt; `worker_finished` code: exit 0 → ok «закончил», timedOut → fail «таймаут», stopped → wait «остановлен», other exit → fail «ошибка».
  - `red_probe_passed`/`failed` verify/ok/fail; `verify_passed`/`failed` verify/ok/fail, label «проверки перед вливанием» when `data.merge === true`.
  - `review_started` review or security (by `data.security`) /start; `review_verdict` APPROVE → ok «одобрено», REQUEST_CHANGES → return «на доработку (N)», else info; entity round and blocking count in detail.
  - `pr_opened` pr/start entity `PR #N`; `pr_updated` pr/info; `checks_passed` pr/ok «CI прошёл»; `checks_failed` pr/fail «CI не прошёл» + sanitized detail.
  - `merged` merge/ok entity short commit (`PR #N` also in entity/detail); `question_asked` human/wait entity question id; `question_answered` human/ok; `human_gate_requested` human/wait entity gates; `human_gate_approved` human/ok; `paused` human/wait reason label; unknown type → run/info with `summarizeEvent` text.
- Segments built sequentially:
  - `run` bar from run start to finish/end (`endedAt: null` for active), status from run status.
  - `task` bar per task: `task_picked` → `task_done`/next `task_picked`/run end.
  - `prepare`: `task_picked` → first `attempt_started`/pause/run end.
  - `code`: `attempt_started` → `worker_finished`; exit 0 opens `verify` at same ts.
  - `verify`: opens after successful `worker_finished` and closes at `verify_passed`/`failed`; `red_probe_*` points attach; merge verify (`data.merge`) without open verify creates segment from previous event ts to outcome, label «проверки перед вливанием».
  - `review`/`security`: `review_started` → `review_verdict` matching round/flag; label «ревью rN»/«безопасность rN».
  - `pr`: `pr_opened`/`pr_updated` → `checks_passed`/`checks_failed`/`merged`/run end; label `PR #N`.
  - `merge`: `merged` without open segment creates [previous event ts, merged ts] label «вливание», status ok.
  - `human`: opened by `question_asked`/`human_gate_requested`/`paused`, reuse open human segment for consecutive wait events; closed ok by `question_answered`/`human_gate_approved`/`run_resumed`; if run ends, closed at run end.
  - Unclosed segments in terminal run get `endedAt` = finish/updated timestamp; in active run stay `endedAt: null`.
- `current`: for active run — open segment's lane/role/label/statusLabel/since/segmentId; if no open segment, derive from `run.phase`/`currentStep` (PREPARING→prepare, WORKING/FIXING→code, VERIFYING→verify, REVIEWING security/reviewer→security/review, MERGING→merge, paused→human); terminal run → null.
- `roles`: statuses derived from current lane/run: active lane role working (human waiting on pause), security asleep when lane omitted/no T2, finished run roles that participated done, others idle; Russian `statusLabel` («работает», «ждёт», «готово», «спит», «простаивает»).
- Sanitization: `detail` and `lastError` via `redactText(..., { worktree, root, maxLength: 160 })` then `sanitizeLine`; text already via `summarizeEvent`; entity sanitized ≤ 60 chars.

- [ ] **Step 1: Write failing tests** in `test/ui-history.test.ts` covering full T2 cycle with return/fix, pause/question, multi-task run, open segments, T1 without Security, unknown event, malformed lines/dates, maxEvents truncation, append after reader creation, partial trailing line completes later, file shrink reparse, redaction of absolute path/session id.
- [ ] **Step 2: Run tests, verify failure** `cd .opencode/skills/scrum-crew/runtime && node --test test/ui-history.test.ts` — FAIL module missing.
- [ ] **Step 3: Implement `src/ui-history.ts`**.
- [ ] **Step 4: Verify** `node --test test/ui-history.test.ts` and `npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(runtime): build crew-loop timeline history model`.

### Task 2: HTTP API истории

**Files:**
- Modify: `.opencode/skills/scrum-crew/runtime/src/ui-server.ts`
- Modify: `.opencode/skills/scrum-crew/runtime/test/ui-server.test.ts`
- Modify: `.opencode/skills/scrum-crew/runtime/test/ui-integration.test.ts`

**Interfaces:**
- Consumes: `createHistoryReader`, `isSafeRunId` from `ui-history.ts`.
- Produces: `createUiHandler(root, assets, history)` and routes `GET /api/history`, `GET /api/history?run=<id>`; 404 JSON `{"error":"run_not_found"}`.

- [ ] **Step 1: Write failing tests** in `ui-server.test.ts` (list/timeline 200 with security headers, 404 unknown and `../` run, POST 405, foreign Host 421, empty project 200 empty runs, malformed events/run.json degrade 200, append visible on next request, `.scrum` unchanged, no project path in JSON) and `ui-integration.test.ts` (history after fixture run includes `task_done`/`run_finished`).
- [ ] **Step 2: Run tests, verify failure** `node --test test/ui-server.test.ts test/ui-integration.test.ts`.
- [ ] **Step 3: Implement routes**; create reader once in `startUiServer`.
- [ ] **Step 4: Verify** both test files and `npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(runtime): serve crew-loop history api`.

### Task 3: Вкладки и статичная отрисовка полотна

**Files:**
- Create: `.opencode/skills/scrum-crew/runtime/ui/timeline.js`
- Create: `.opencode/skills/scrum-crew/runtime/ui/timeline.css`
- Modify: `.opencode/skills/scrum-crew/runtime/ui/index.html`, `ui/style.css`, `ui/app.js`, `ui/scene.js`
- Modify: `.opencode/skills/scrum-crew/runtime/src/ui-server.ts`, `test/ui-server.test.ts`

**Interfaces:**
- `scene.js` adds `setActive(active: boolean)` to skip updates/draw while false.
- `timeline.js` exports `createTimelineView({ onStatus? })` returning `{ activate(), deactivate(), refresh() }` and renders into existing DOM ids.

- [ ] **Step 1: Write failing static tests** in `ui-server.test.ts`: `/timeline.js` and `/timeline.css` served with JS/CSS content types and security headers; index contains tablist, buttons «Офис»/«Хронология», timeline panel, `timeline.css`, no external URLs.
- [ ] **Step 2: Run test, verify failure**.
- [ ] **Step 3: Add markup, assets whitelist, CSS, timeline renderer** (run select, summary, roles strip, axis ticks, lanes, segment bars, event point buttons with marks ○ ● × ↩ ‖ ·, connectors, current marker, legend, event card, empty state), DOM via `textContent`, monochrome styles, reduced-motion.
- [ ] **Step 4: Wire tabs** in `app.js` with `#office`/`#timeline` hash, `aria-selected`, hide panels, `scene.setActive`; verify static tests and `node --test test/` + `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(runtime): add timeline tab to crew-loop ui`.

### Task 4: Управление полотном и живое обновление

**Files:**
- Modify: `.opencode/skills/scrum-crew/runtime/ui/timeline.js`, `ui/timeline.css`, `ui/app.js`

- [ ] **Step 1: Add controls and live behavior**: run change resets zoom/scroll/card; preserve selection across index refresh; zoom ± and «Вписать»; follow right edge when live and scrolled to edge; «К сейчас» when away; poll index every 5000 ms and selected timeline every 1000 ms only while active and document visible, resync on visibility; connection banner with last time and backoff without clearing data; current label «сейчас · роль · действие»; card close on ×/Escape and focus restoration; preserve selected element and scroll position across refresh.
- [ ] **Step 2: Verify** `node --test test/`, `npm run typecheck`, manual browser check on fixture run and static file checks; ensure office does not animate while hidden.
- [ ] **Step 3: Commit** `feat(runtime): make timeline live and navigable`.

### Task 5: Документация и финальная проверка

**Files:**
- Modify: `docs/runtime/ARCHITECTURE.md`, `docs/runtime/SECURITY.md`, `docs/runtime/CONTRACTS.md`, `docs/runtime/README.md`, `docs/runtime/CLI.md`, `docs/runtime/TESTING.md`, `.opencode/skills/scrum-crew/runtime/README.md`, `README.md`
- Keep: `docs/superpowers/specs/2026-12-19-crew-loop-timeline-design.md`, `docs/superpowers/plans/2026-12-19-crew-loop-timeline.md`

- [ ] **Step 1: Update documentation** for `ui-history.ts`, `/api/history`, cache cap, tabs, read-only/security rules, tests list.
- [ ] **Step 2: Run full verification** `node --test test/` and `npm run typecheck` in runtime; confirm `.scrum` unchanged; review manual checklist.
- [ ] **Step 3: Commit** `docs(runtime): document crew-loop timeline view`.
