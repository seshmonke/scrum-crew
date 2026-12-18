# Crew-loop UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Локальный живой 2D-офис `crew-loop ui`, который показывает роли, этапы, последние действия ботов и события запуска по данным `.scrum`.

**Architecture:** Рантайм получает потоковую запись лога шага, модуль активности разбирает NDJSON OpenCode, модель снимка превращает файлы `.scrum` в нормализованный снимок, HTTP-сервер отдаёт статику и `/api/snapshot` только на `127.0.0.1`, а страница на Canvas рисует офис и опрашивает снимок.

**Tech Stack:** Node.js 26 (нативный TypeScript, `node:test`, `node:http`), статические HTML/CSS/JS, Canvas 2D. Без новых зависимостей и сборки.

**Spec:** `docs/superpowers/specs/2026-12-18-crew-loop-ui-design.md`

## Global Constraints

- Node.js ≥ 26, TypeScript только с erasable syntax, импорты с `.ts` и `import type`.
- Ноль новых runtime-зависимостей и ноль шага сборки; devDependencies не меняются.
- Интерфейс только читает `.scrum`; сервер слушает только `127.0.0.1`.
- В браузер не уходят промпты, reasoning, сырой вывод инструментов, сырые логи, session id и абсолютные пути.
- Язык интерфейса — русский; названия ролей — Worker, Reviewer, Security, Runtime.
- Порт по умолчанию — 4780; флаги `--port N`, `--no-open`; `CREW_LOOP_ROOT` учитывается.
- `process.ts` сохраняет прежний контракт `CommandResult` и лимит `maxBufferBytes` для памяти.

## Review Focus

- Битый или недописанный JSON в `events.jsonl`, `run.json` и логе шага: страница не должна падать или показывать мусор — только пропуск строки/предупреждение.
- Секреты и абсолютные пути в аргументах команд, путях и тексте ошибок: не должны попадать в снимок; проверяется тестами маскировки.
- Лог прошлого шага с тем же именем после `resume` или нового запуска: не должен выдаваться за текущую активность (проверка давности и усечение при старте процесса).
- Потеря связи, скрытая вкладка и перезагрузка: последний снимок остаётся, старые переходы не проигрываются, после восстановления состояние синхронизируется.
- Чужой `Host`, POST и путь с `..`: сервер отвечает 421/405/404 и не отдаёт файлы вне фиксированного набора.

---

### Task 1: Потоковая запись лога шага

**Files:**
- Modify: `.opencode/skills/scrum-crew/runtime/src/process.ts`
- Create: `.opencode/skills/scrum-crew/runtime/test/process.test.ts`

**Interfaces:**
- Consumes: `runProcess(options: ProcessOptions): Promise<CommandResult>` без изменения сигнатуры.
- Produces: `stdoutPath`/`stderrPath` создаются и усекаются до запуска процесса; каждый чанк пишется в файл сразу, включая незавершённую строку; файлы закрываются при завершении, ошибке запуска или убийстве процесса.

- [ ] **Step 1: Написать падающий тест** `test/process.test.ts`: дочерний процесс печатает `first\n`, ждёт 300 мс, печатает `second\n`; опрос файла находит `first\n` до разрешения `runProcess`, после завершения в файле обе строки; отдельный тест проверяет, что файл усечён при новом запуске и что неполный UTF-8 на границе чанков сохраняется в файле целиком (дочерний процесс пишет байты `Buffer.from('{"t":"привет"}\n')` двумя чанками, разрезая символ).
- [ ] **Step 2: Запустить тест и убедиться, что он падает** (`node --test test/process.test.ts`): файла нет во время работы процесса.
- [ ] **Step 3: Реализовать запись в `process.ts`**: открыть `fd` через `openSync(path, "w")` после `ensureDir`; в обработчиках `data` писать сырой `Buffer` через цикл `writeSync`; в `finish` закрывать дескрипторы один раз; убрать финальный `writeFileSync` логов; в синхронном `catch` вокруг `spawn` закрыть дескрипторы.
- [ ] **Step 4: Проверить** `node --test test/process.test.ts test/integration.test.ts` и `npm run typecheck`.
- [ ] **Step 5: Коммит** `feat(runtime): stream process logs while step runs`.

### Task 2: Разбор активности агента

**Files:**
- Create: `.opencode/skills/scrum-crew/runtime/src/tail.ts`
- Create: `.opencode/skills/scrum-crew/runtime/src/activity.ts`
- Create: `.opencode/skills/scrum-crew/runtime/test/activity.test.ts`

**Interfaces:**
- `tail.ts`: `readTailText(path: string, maxBytes = 65_536): { text: string; size: number; mtimeMs: number } | null`; `completeLines(text: string): string[]` (только строки с завершающим `\n`).
- `activity.ts`:
  - `type ToolKind = "read" | "edit" | "write" | "command" | "search" | "list" | "fetch" | "web" | "task" | "plan" | "other"`.
  - `interface ToolActivity { ts: string; kind: ToolKind; tool: string; label: string; target: string; ok: boolean }`.
  - `interface ActivitySummary { available: boolean; current: ToolActivity | null; recent: ToolActivity[] }`.
  - `sanitizeLine(value: string, maxLength: number): string` — убирает управляющие символы/ANSI, схлопывает пробелы, обрезает.
  - `normalizeToolEvent(line: string, options?: { observedAt?: Date; worktree?: string | null; root?: string | null }): ToolActivity | null`.
  - `summarizeActivity(text: string, fallbackIso: string, options?: { worktree?: string | null; root?: string | null }): ActivitySummary`.
  - `agentLogName(key: string): string` — `key.replace(/[^A-Za-z0-9._-]/g, "-")`, используется адаптером и UI.

- [ ] **Step 1: Написать падающие тесты** `test/activity.test.ts`: пример `tool_use` с `bash` и командой `TOKEN=secret pnpm test -- --run` даёт `label: "запускает"`, цель `pnpm test` без `secret`; `read` с абсолютным путём внутри `worktree` даёт относительный путь; путь вне worktree — только имя файла; `write`/`edit` → «создаёт»/«правит»; `grep` → «ищет» с шаблоном; `webfetch` → только хост; `todowrite` → «обновляет план»; неизвестный инструмент — безопасная общая подпись; `text`/`reasoning` и строки с `output` игнорируются; `state.status: "error"` даёт `ok: false`; неполная последняя строка игнорируется; последние 5 действий возвращаются по порядку; `createdAt` не используется, `ts` берётся из `timestamp` или `fallbackIso`; `readTailText` на файле больше лимита возвращает хвост и `completeLines` отбрасывает обрезанную первую строку.
- [ ] **Step 2: Убедиться, что тесты падают** (`node --test test/activity.test.ts`): модулей нет.
- [ ] **Step 3: Реализовать `tail.ts` и `activity.ts`** по интерфейсам выше. Для `bash`: первая простая команда до `&&`/`;`/`|`, без ведущих присваиваний `VAR=...`, до трёх токенов, токены с `=`, `token|secret|password|api[_-]?key|://...@` заменяются на `***`, итог ≤ 64 символов. Для путей: убрать префикс `worktree`/`root`, иначе для абсолютного пути оставить `basename`. Вывод и ошибки инструментов не разбирать.
- [ ] **Step 4: Проверить** `node --test test/activity.test.ts` и `npm run typecheck`.
- [ ] **Step 5: Коммит** `feat(runtime): parse live agent tool activity`.

### Task 3: Модель снимка `.scrum`

**Files:**
- Create: `.opencode/skills/scrum-crew/runtime/src/ui-model.ts`
- Create: `.opencode/skills/scrum-crew/runtime/test/ui-model.test.ts`

**Interfaces:**
- `buildSnapshot(root: string, options?: { now?: Date }): UiSnapshot` — никогда не бросает исключение из-за отсутствующих/битых файлов.
- `summarizeEvent(record: RawEvent, context: { taskTier: string | null }): Omit<UiEvent, "id">` — экспортируется для тестов.
- `UiSnapshot`:
  - `version: 1`, `generatedAt: string`, `project: string`, `mode: "live" | "last" | "empty"`.
  - `state: { phase: string | null; sprint: number | null; stop: boolean }`.
  - `run: { id, active, status, sprint, taskId, taskTitle, taskTier, phase, attempt, reviewRound, startedAt, updatedAt, pause: { reason, questionId, gates } | null, usage: { tokens, costUsd, usageMissing }, processedTasks, lastError } | null`.
  - `roles: Record<"runtime" | "worker" | "reviewer" | "security", { status: "working" | "idle" | "asleep" | "waiting" | "done" | "error"; bubble: string | null; bubbleAt: string | null; detail: string }>`.
  - `stage: { flowStep: "prepare" | "worker" | "checks" | "review" | "security" | "merge" | "human" | "done" | "idle"; wait: boolean; waitText: string | null }`.
  - `activity: { available: boolean; current: ToolActivity | null; recent: ToolActivity[] }`.
  - `events: UiEvent[]` (последние 10 событий выбранного запуска, по возрастанию времени).
  - `warnings: string[]`.
- `UiEvent`: `{ id: string; ts: string; type: string; task: string | null; role: "runtime" | "worker" | "reviewer" | "security" | "human" | null; tone: "neutral" | "good" | "warn" | "bad"; text: string; handoff: { from: Station; to: Station; tone: "normal" | "bad" | "good" | "wait" } | null; celebrate: boolean }`, где `Station = "board" | "worker" | "checks" | "reviewer" | "security" | "merge" | "human" | "hub"`.

- [ ] **Step 1: Написать падающие тесты** `test/ui-model.test.ts`: пустой каталог → `mode: "empty"`, без исключения; `state.json` с `active_run` и `run.json` в фазе `WORKING` с `currentStep.key = "worker:1"` → `mode: "live"`, worker `working`, runtime `idle`, security `asleep`, flowStep `worker`, bubble по фазе без лога; с логом `worker-1.stdout.jsonl` (свежий mtime) → bubble содержит «правит src/a.ts» и `bubbleAt` из события; старый лог (mtime раньше старта шага на 10 с) игнорируется; фазы `VERIFYING` → runtime `working`, `checks`; `REVIEWING` с `reviewer:1` → reviewer `working`, bubble из лога; `security:1` → security `working`, flowStep `security`; `MERGING` → runtime `working`, `merge`; `paused` с `reason: "question"` → worker `waiting`, `stage.wait`, `flowStep: "human"`, `waitText` содержит номер вопроса; `human_gate` с gates → текст подтверждения; `budget` → пауза бюджета; терминальный `finished` → `mode: "last"`, `flowStep: "done"`; T2 из brief делает security `idle`, не `asleep`; события фильтруются по `run.id`, берутся последние 10, у `review_verdict` верный `handoff` (REQUEST_CHANGES → worker, APPROVE без T2 → merge, APPROVE T2 у security → merge, у основного ревьюера T2 → null), `task_done` → `celebrate: true`; `question_asked`/`paused` → handoff в human; битая строка событий пропускается; `lastError` с управляющими символами очищен и обрезан; абсолютный `worktree` не встречается в JSON снимка.
- [ ] **Step 2: Убедиться, что тесты падают** (`node --test test/ui-model.test.ts`).
- [ ] **Step 3: Реализовать `ui-model.ts`**: читать `state`, `board`, `run` через безопасные обёртки (сначала `state.active_run`, затем `last_run`, затем `latestRunId`); Tier из `brief.md` через `parseBrief`; выбрать лог только для активного шага агента (`worker:`, `reviewer:`, `security:`), проверить безопасные сегменты пути и свежесть mtime; активность только для live-режима; роли и stage по таблице фаз/шагов/пауз; тексты событий по белому списку типов; `lastError` через `sanitizeLine`; `events.jsonl` читать хвостом, фильтровать по `run.id`, id события — sha1 строки; никаких абсолютных путей в снимке.
- [ ] **Step 4: Проверить** `node --test test/ui-model.test.ts` и `npm run typecheck`.
- [ ] **Step 5: Коммит** `feat(runtime): build UI snapshot from scrum state`.

### Task 4: Локальный HTTP-сервер и команда `ui`

**Files:**
- Create: `.opencode/skills/scrum-crew/runtime/src/ui-server.ts`
- Create: `.opencode/skills/scrum-crew/runtime/test/ui-server.test.ts`
- Modify: `.opencode/skills/scrum-crew/runtime/src/commands.ts`
- Modify: `.opencode/skills/scrum-crew/runtime/src/cli.ts`

**Interfaces:**
- `startUiServer(options: { root: string; port: number; host?: "127.0.0.1" }): Promise<{ url: string; port: number; close(): Promise<void> }>` — `port: 0` разрешён для тестов; `host` всегда `127.0.0.1`.
- `commandUi(root: string, options: { port: number; open: boolean }): Promise<number>` в `commands.ts`.
- CLI: `crew-loop ui [--port N] [--no-open]`; порт 1..65535, иначе exit 2; занятый порт → сообщение и exit 1; `Ctrl+C`/SIGTERM → закрыть сервер и exit 0.

- [ ] **Step 1: Написать падающие тесты** `test/ui-server.test.ts` со статикой-заглушкой или реальными файлами после Task 5: `GET /api/snapshot` → 200 JSON с `version: 1` и `Cache-Control: no-store`; `POST /api/snapshot` → 405; `GET /nope` и `GET /../package.json` → 404; `Host: evil.test` → 421; ответы содержат CSP без `unsafe-inline`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`; `GET /`, `/style.css`, `/app.js`, `/scene.js` отдают нужные Content-Type; сервер слушает `127.0.0.1`; после запроса снимка содержимое `.scrum` не изменилось; битый `state.json` не даёт 500; закрытие сервера освобождает порт. Для тестов статики допускается создать `ui/`-файлы в Task 5 раньше, но краснота фиксируется отсутствием `ui-server.ts`.
- [ ] **Step 2: Убедиться, что тесты падают** (`node --test test/ui-server.test.ts`).
- [ ] **Step 3: Реализовать `ui-server.ts`, `commandUi`, разбор `ui` в `cli.ts`** и обновить `HELP`. Проверка Host: только `localhost` и `127.0.0.1` (с портом или без); отвечать 421 текстом. CSP: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. Статика читается из `runtime/ui/` один раз при старте; неизвестный путь → 404. Автооткрытие браузера: `xdg-open`/`open`/`cmd /c start` через `spawn` с `detached`, ошибки игнорируются; при `open: false` не запускать.
- [ ] **Step 4: Проверить** `node --test test/ui-server.test.ts`, `node .opencode/skills/scrum-crew/runtime/src/cli.ts ui --port 0` → exit 2, `--help` содержит `ui`.
- [ ] **Step 5: Коммит** `feat(runtime): add crew-loop ui server and command`.

### Task 5: Страница офиса

**Files:**
- Create: `.opencode/skills/scrum-crew/runtime/ui/index.html`
- Create: `.opencode/skills/scrum-crew/runtime/ui/style.css`
- Create: `.opencode/skills/scrum-crew/runtime/ui/scene.js`
- Create: `.opencode/skills/scrum-crew/runtime/ui/app.js`

**Interfaces:**
- `scene.js` экспортирует `createScene(canvas, options: { onSelectRole(role), reducedMotion: boolean }): { setSnapshot(snapshot, options?: { animateEvent?: UiEvent | null }); setSelected(role: string | null); destroy(): void }`.
- `app.js`: опрос `/api/snapshot` раз в 500 мс (пауза при `document.hidden`), экран «нет связи» после 2 ошибок с backoff до 2 с, шапка, лента, карточка роли, клавиатурное закрытие по Escape, `aria-live` для смены этапа; все данные выводятся через `textContent`.

- [ ] **Step 1: Собрать разметку и стили** `index.html` + `style.css`: шапка (проект, статус-пилюля, спринт/задача, попытка/раунд, таймер, токены/стоимость), сцена 16:10 с Canvas 960×600 и DOM-слоем (подписи станций, кнопки-таблички ролей, облачка, кнопка закрытия карточки, карточка роли, плашка «нет связи», пустое состояние), лента событий. Палитра: бумага `#f3ead8`, панель `#fffaf0`, чернила `#2f2a24`, шалфей `#7ba686`, терракота `#e2725b`, горчица `#f2c14e`, пыльно-синий `#6d8fb3`. Пиксельные тени, скругления, системные шрифты, без внешних ресурсов. `@media (prefers-reduced-motion: reduce)` отключает CSS-анимации; узкие окна складывают шапку и уменьшают сцену.
- [ ] **Step 2: Нарисовать сцену в `scene.js`**: комната 960×600, дощатый пол, ковёр, растения, кот на подушке, станции «Задачи»/«Проверки»/«Выпуск», столы Worker/Reviewer/Runtime, угол Security, кресло и торшер человека; пиксельные спрайты 4 персонажей рисуются кодом (без внешних изображений), состояния `working` (печать/покачивание), `idle`, `asleep` (Zzz), `waiting`, `done`, `error`; активная станция подсвечивается, дорожки процесса показывают текущий этап; анимация переноса папки Runtime по `event.handoff` (hub → from → to → hub) и конфетти по `celebrate`; при `reducedMotion` анимации переноса и конфетти отключаются; `ResizeObserver`/DPR не нужны, canvas имеет фиксированную логическую сетку 960×600 с `image-rendering: pixelated`.
- [ ] **Step 3: Реализовать `app.js`**: загрузка начального снимка, `seenEvents` заполняется событиями первого снимка (без повтора анимаций), новые события после опроса передаются в сцену по одному (очередь не больше 4, лишние сворачиваются в последнее состояние); шапка и лента; карточка роли с последними действиями (✓/✗, время), `lastError` и подсказкой команды для паузы (`crew-loop answer <id> --text "…"`, `crew-loop approve <task>`, `crew-loop resume`); «нет связи» после 2 ошибок, при восстановлении события пересинхронизируются без анимаций; при `document.hidden` опрос приостанавливается, при возврате — сразу один запрос и пересинхронизация; пустой режим и режим последнего запуска; таймер по `startedAt`/`updatedAt`; `textContent` везде.
- [ ] **Step 4: Проверить вручную в браузере** на синтетическом снимке/сервере: все режимы (worker, reviewer, security, merge, пауза, завершено, пусто), клики по персонажам, лента, потеря связи (остановить сервер), narrow viewport (~700px), reduced motion. Сделать скриншоты и просмотреть их.
- [ ] **Step 5: Коммит** `feat(runtime): add local pixel office UI`.

### Task 6: Интеграционная проверка и документация

**Files:**
- Modify: `docs/runtime/CLI.md`, `docs/runtime/CONTRACTS.md`, `docs/runtime/ARCHITECTURE.md`, `docs/runtime/SECURITY.md`, `docs/runtime/TESTING.md`, `docs/runtime/README.md`
- Modify: `README.md`, `.opencode/skills/scrum-crew/runtime/README.md`
- Maybe create: `test/ui-integration.test.ts` (сквозной прогон fixture + сервер).

**Interfaces:**
- Публичная команда и её поведение описаны в `CLI.md`; потоковая запись лога — в `CONTRACTS.md`; UI-модули — в `ARCHITECTURE.md`; границы — в `SECURITY.md`.

- [ ] **Step 1: Добавить сквозной тест** `test/ui-integration.test.ts`: на fixture с fake-адаптером и `sleepMs` запустить `crew-loop run --sprint 1` в фоне, дождаться активного worker-шага, запросить снимок у `startUiServer` и проверить `mode: "live"`, worker `working`, `stage.flowStep: "worker"`; остановить прогон/дождаться финиша; убедиться, что `.scrum` не изменился от запросов UI; проверить, что при активном шаге без лога снимок отдаётся без активности.
- [ ] **Step 2: Обновить документацию** кратко и по делу: команда `ui`, флаги, порт, локальность, ограничения (последнее завершённое действие, только три роли и рантайм, нет управления), потоковая запись лога, новые модули, безопасность, тесты. В `README.md` — короткий абзац в разделе рантайма.
- [ ] **Step 3: Финальные проверки**: `node --test test/` (все тесты), `npm run typecheck`, `git diff --check`, быстрый smoke `crew-loop ui` на fixture с реальным браузером/скриншотом.
- [ ] **Step 4: Коммит** `docs(runtime): document crew-loop ui`.
