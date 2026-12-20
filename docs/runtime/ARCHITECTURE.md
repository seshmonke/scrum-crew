# Архитектура crew-loop

## Компоненты

```text
.opencode/skills/scrum-crew/runtime/
  src/cli.ts          разбор аргументов и exit codes
  src/commands.ts     init, validate, close, check-upgrade, run, resume, status, stop, answer, approve, ui
  src/config.ts       дефолты, merge, проверка loop.json
  src/public-rules.ts единые правила check:public и санитизация
  src/roles.ts        каталог ролей и карточка роли для prompt
  src/preflight.ts    preflight планирования: owns, контракты, даты
  src/close.ts        валидатор закрытия и канонический trace
  src/upgrade.ts      golden-проверка проектных блоков
  src/schemas.ts      state, board, budget, events, brief, review
  src/frontmatter.ts  строгий парсер YAML-подмножества
  src/store.ts        пути, атомарные записи, lock, карта, события
  src/git.ts          git worktree, diff, rebase, merge, push
  src/github.ts       gh auth, label, PR, checks, merge
  src/gates.ts        owns, protected, размер, артефакты, review, RED-проба
  src/machine.ts      таблица переходов состояний задачи
  src/adapters.ts     AgentRunner: OpenCode и fake
  src/process.ts      запуск процессов, таймауты, STOP, группы процессов, потоковые логи
  src/loop.ts         основной цикл, выбор задачи, подготовка и worker-фаза
  src/loop-context.ts EXIT, опции и LoopContext
  src/loop-support.ts состояние, persist, лимиты, STOP, brief hash
  src/loop-prompts.ts prompt worker/reviewer и вопрос
  src/review-scope.ts выбор full/delta, прошлый артефакт и статистика delta
  src/loop-review.ts  verify, RED-проба, ревью и approve
  src/loop-merge.ts   идемпотентный merge, PR/checks, exact-head проверка
  src/metrics.ts      агрегаты ревью по events.jsonl и run.json
  src/util.ts         атомарная запись, glob, пути, утилиты
  src/tail.ts         чтение хвоста файла и разбор завершённых строк
  src/activity.ts     разбор NDJSON OpenCode в безопасные действия инструментов
  src/ui-model.ts     снимок .scrum для локального интерфейса
  src/ui-history.ts   история запусков и таймлайн этапов из events.jsonl
  src/ui-server.ts    HTTP-сервер только на 127.0.0.1 и фиксированная статика
  ui/                 index.html, style.css, app.js, scene.js, timeline.js,
                      timeline.css (Canvas и SVG/DOM, без сборки)
```

## Поток управления

```mermaid
flowchart TD
  CLI["crew-loop run / resume"] --> VALIDATE["validate: config, state, map, agents"]
  VALIDATE -->|fail| EXIT3["exit 3"]
  VALIDATE -->|ok| LOCK["acquire run.lock"]
  LOCK --> RUN["run.json + state.active_run"]
  RUN --> CHECK{"STOP / stop.request / бюджет?"}
  CHECK -->|STOP| STOPPED["status=stopped, exit 5"]
  CHECK -->|бюджет| BUDGET["status=paused, exit 6"]
  CHECK -->|ok| SELECT["выбор задачи из board.json"]
  SELECT -->|нет задач| FINISH["status=finished, exit 0"]
  SELECT --> PREP["PREPARING"]
  PREP --> WORK["WORKING / FIXING: OpenCode worker"]
  WORK --> VERIFY["VERIFYING: код и команды"]
  VERIFY -->|fail и есть попытки| WORK
  VERIFY -->|fail и лимит| LIMIT["pause / defer"]
  VERIFY -->|pass| REVIEW["REVIEWING: свежий reviewer"]
  REVIEW -->|REQUEST_CHANGES| WORK
  REVIEW -->|APPROVE| MERGE["MERGING: merge train"]
  MERGE -->|CI red и есть циклы| WORK
  MERGE -->|merged| DONE["DONE: board + state + events"]
  DONE --> SELECT
```

## Машина состояний задачи

```mermaid
stateDiagram-v2
  [*] --> READY
  READY --> PREPARING: task_picked
  PREPARING --> WORKING: worktree + setup + openspec
  WORKING --> VERIFYING: worker exit 0
  VERIFYING --> REVIEWING: гейты и verify pass
  VERIFYING --> FIXING: гейт/verify fail
  REVIEWING --> FIXING: REQUEST_CHANGES
  REVIEWING --> MERGING: APPROVE (+ security для T2)
  FIXING --> VERIFYING: worker exit 0
  MERGING --> DONE: squash-merge
  MERGING --> FIXING: красный CI
  READY --> PAUSED: human gate
  PREPARING --> PAUSED: вопрос/ошибка
  WORKING --> PAUSED: вопрос/лимит/бюджет
  VERIFYING --> PAUSED: лимит/бюджет
  REVIEWING --> PAUSED: лимит/бюджет
  MERGING --> PAUSED: лимит/бюджет
  READY --> DEFERRED: onLimit=defer
  PAUSED --> PREPARING: resume/approve/answer
  PAUSED --> WORKING: resume/answer
  PAUSED --> VERIFYING: resume
  PAUSED --> REVIEWING: resume
  PAUSED --> FIXING: resume
  PAUSED --> MERGING: resume
  DEFERRED --> READY: ручное решение
  DONE --> [*]
```

Внутренние фазы рана: `PREPARING`, `WORKING`, `VERIFYING`, `REVIEWING`,
`FIXING`, `MERGING`. Терминальные статусы задачи в `board.json`: `done`,
`deferred`, `blocked`; активные: `claimed`, `in_progress`, `changes_requested`,
`in_review`, `approved`, `merging`; исходный: `ready`.

## Sequence задачи

```mermaid
sequenceDiagram
  participant R as crew-loop
  participant G as Git worktree
  participant W as Worker (OpenCode)
  participant V as Verify/RED
  participant Rev as Reviewer (OpenCode)
  participant GH as GitHub/local main

  R->>G: worktree add -b task/<id>-<slug> от base
  R->>W: brief + owns + артефакты
  W-->>R: exit code + report/handoff/evidence
  R->>G: commit изменений задачи
  R->>V: owns, protected, размер, RED-проба, verify
  V-->>R: exit code + evidence
  R->>Rev: brief, diff, report, evidence, head, scope (свежая сессия)
  Rev-->>R: .scrum/reviews/NN-<task>-r<n>.md с head
  R->>R: YAML frontmatter: APPROVE / REQUEST_CHANGES + exact head
  R->>V: rebase/merge base + повторный verify + сверка diff с отревьюенным
  R->>GH: push + PR + label reviewed + checks
  GH-->>R: checks pass
  R->>GH: squash-merge
  R->>R: board done, events, cleanup worktree
```

## Адаптер OpenCode

`AgentRunner` принимает `cwd`, агента, модель, prompt, session id, лог-каталог,
таймаут и `shouldStop`. Реализации:

- `OpenCodeAgentRunner` запускает
  `opencode run --agent <id> --format json --auto --standalone --archived` с
  явным `--model`, если модель задана, и `--session`, если сессия продолжается.
  Рабочий каталог процесса — task worktree.
- `FakeAgentRunner` читает JSON-сценарий по ключам шагов (`worker:1`,
  `reviewer:1`, `security:1`, `worker:1-answer`) и пишет файлы в worktree.

`validate` проверяет через `opencode debug agents`, что настроенные агенты
загружены, имеют режим `primary` или `all` и что вычисленные правила
permissions запрещают запись состояния, внешние каталоги, `question`,
субагентов, push и merge. Это защищает от молчаливого отката OpenCode на
агента по умолчанию.

Использование токенов берётся из `opencode session export <sessionID>` с
вычетом накопленной базы из `run.json.usage.sessions` по `sessionId`: один
вызов добавляет только прирост, поэтому возобновлённая сессия не удваивает
расход. Поток `--format json` служит для `sessionID`, логов, диагностики и
fallback по `step_finish` (расход текущего вызова), если экспорт недоступен.
Для старой возобновлённой сессии без базы накопленный экспорт не
вычитается вслепую: используется stream, иначе `usageMissing` и
предупреждение. Нет usage — бюджет по стоимости и токенам не блокирует,
пишется событие `budget_warning`. Лог шага пишется на диск по мере
поступления чанков, поэтому его хвост доступен во время работы шага.

## Локальный интерфейс `crew-loop ui`

```text
.scrum/ + лог шага --> ui-model.ts --> /api/snapshot --> app.js --> Canvas-сцена
                         ^  activity.ts      (GET, 500 мс)     + DOM-облачка/лента
                         |  tail.ts
events.jsonl, run.json, state.json, board.json, brief.md

.scrum/events.jsonl + runs/*/run.json --> ui-history.ts --> /api/history --> timeline.js
                                            (кеш 20k, дозапись)  (GET)          (SVG/DOM)
```

- `crew-loop metrics --sprint N [--json]` читает `events.jsonl` и
  `runs/*/run.json`, не меняет файлы и печатает агрегаты ревью: число,
  `REQUEST_CHANGES`, P0–P3, scope, длительность, usage и долю стоимости.
- `commandUi` поднимает `startUiServer` на `127.0.0.1` (порт по умолчанию
  4780) и печатает адрес; браузер открывается через `xdg-open`/`open`/`cmd`
  и не является обязательным.
- Сервер не хранит состояние и не пишет в `.scrum`: на каждый
  `GET /api/snapshot` он собирает снимок из `state.json`, `board.json`,
  последнего/активного `run.json`, хвоста `events.jsonl` и brief задачи.
  Отсутствующие или временно битые файлы дают предупреждение в снимке, а не
  500. События фильтруются по выбранному запуску, последние 10 попадают в
  снимок.
- `activity.ts` читает только строки `tool_use` из `worker-*.stdout.jsonl`,
  `reviewer-*.stdout.jsonl` или `security-*.stdout.jsonl` текущего шага.
  Лог игнорируется, если он старше старта шага больше чем на 2 секунды
  (защита от лога прошлого шага после `resume`). Наружу уходят вид
  действия, подпись, безопасная цель (относительный путь, короткая команда
  без секретов, шаблон, хост) и признак успеха; `text`, `reasoning` и вывод
  инструментов не разбираются.
- `ui-model.ts` превращает фазы, шаги и паузы в роли и этап сцены, а
  события — в русские подписи, тон и подсказки `handoff`/`celebrate`.
  Снимок не содержит абсолютных путей, session id, промптов и сырых логов.
- `ui-history.ts` строит список запусков (`GET /api/history`) и таймлайн
  выбранного запуска (`GET /api/history?run=<id>`) из `events.jsonl` и
  `runs/*/run.json`, при необходимости читая `state.json`, `board.json` и
  brief. Кеш в памяти ограничен последними 20 000 событиями (при обрезке —
  предупреждение), файл дочитывается по размеру и mtime и перечитывается
  при уменьшении. Отрезки этапов строятся последовательно по событиям:
  запуск, задача, подготовка, код, проверки, ревью, безопасность, PR и CI,
  вливание, человек. Тексты и детали очищаются и обрезаются, абсолютные
  пути и session id не попадают в ответ.
- Страница `ui/` — статический HTML/CSS/JS без сборки и внешних ресурсов.
  Вкладки «Офис» и «Хронология» переключаются через hash; офис на скрытой
  вкладке не рисуется. `app.js` опрашивает снимок раз в 500 мс (пауза при
  скрытой вкладке), обновляет шапку, ленту, облачка и карточку роли;
  `scene.js` рисует пиксельную комнату и персонажей на Canvas. Новые
  события анимируют перенос папки Runtime между станциями; при загрузке,
  возврате на вкладку и восстановлении связи история не проигрывается
  заново. При `prefers-reduced-motion` движение и конфетти отключаются.
- `timeline.js` рисует выбранный запуск в SVG/DOM: ось времени, дорожки
  этапов с ролями, отрезки со статусами, кликабельные точки событий,
  соединители и маркер «сейчас». Доступны выбор запуска, зум, «Вписать»,
  горизонтальная прокрутка, «К сейчас» и карточка события. Живой запуск
  обновляется раз в секунду, список запусков — раз в 5 секунд, только
  пока вкладка активна и страница видима; при потере связи показывается
  баннер и запросы повторяются с паузой.

## Хранение и восстановление

- Каноническое состояние рана — `.scrum/runs/<run-id>/run.json`.
- Публичные снимки — `.scrum/state.json`, `board.json`, `budget.json`,
  `events.jsonl`, `.scrum/README.md`; их пишет только рантайм.
- Перед шагом в `run.json` пишется `currentStep`. После падения процесса
  `resume` видит незавершённый шаг и повторяет его. Для worker повтор не
  расходует новую попытку.
- Артефакты задачи после каждого шага копируются в
  `.scrum/runs/<run-id>/checkpoints/<task>/`.
- Внешние эффекты идемпотентны: существующий PR ищется по head-ветке,
  merge проверяется через `gh pr view`, работа с веткой — через
  `git ls-remote` и `git worktree list`.
- Lock `.scrum/locks/run.lock` содержит `runId`, `pid`, `hostname`, время.
  Живой PID на этом хосте блокирует второй запуск; мёртвый PID позволяет
  `resume` забрать lock. Lock с другого хоста не снимается автоматически.

## Инварианты

1. Ни один переход фазы не выполняется без записи в `run.json`.
   Во время активного run только рантайм пишет состояние, доску, события,
   бюджет и карту; вне run phase и карту на границах церемоний ведёт SM,
   а доску и brief перед run — планировщик.
2. `events.jsonl` только дополняется; недописанная последняя строка
   восстанавливается, целая битая строка — ошибка.
3. Merge идёт строго по одной задаче; параллельный merge запрещён.
4. Защищённые пути не попадают в diff задачи; task-артефакты разрешены.
   Ручной LLM-оркестратор архивный: активный скилл ведёт планирование и
   церемонии, сборку исполняет только `crew-loop`.
5. Push, PR, label и merge выполняет только рантайм.
6. Worker и reviewer не получают GitHub-токены и git credential переменные.
7. `.scrum/STOP` проверяется перед каждым шагом и во время процессов.
8. Force push не используется.
9. Повторный `verify` обязателен после rebase или merge base.
10. APPROVE-артефакт обязателен до метки `reviewed` и merge.
