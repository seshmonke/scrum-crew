# Контракты crew-loop

Все JSON-файлы используют UTF-8, схему `schema: 1`. Неизвестные ключи в
`loop.json` отклоняются. JSON-снимки пишутся атомарно: временный файл в том
же каталоге, fsync, rename. `events.jsonl` только дополняется: запись строки
и fsync.

## Кто пишет какой файл

| Файл | Кто пишет | Когда |
|---|---|---|
| `.scrum/loop.json` | человек / `crew-loop init` | до запуска |
| `.scrum/state.json` | рантайм во время run; планировщик/SM вне run | каждый переход и persist; phase на границах спринта |
| `.scrum/board.json` | рантайм во время run; планировщик до run | выбор, смена статуса, финал |
| `.scrum/events.jsonl` | только рантайм; SM дописывает close-событие вне run | каждое событие, append + fsync |
| `.scrum/budget.json` | только рантайм | после каждого шага и persist |
| `.scrum/README.md` | рантайм во время run; планировщик до run; SM на границах церемоний после run | каждый persist и границы фаз |
| `.scrum/runs/<run-id>/run.json` | только рантайм | до и после каждого шага |
| `.scrum/runs/<run-id>/<task>/<step>.stdout.jsonl`, `.stderr.log` | только рантайм | потоково во время шага; файлы усекаются при старте процесса |
| `.scrum/locks/run.lock` | только рантайм | захват, heartbeat, освобождение |
| `.scrum/sprints/NN/tasks/<id>/brief.md` | планировщик до run | до выбора задачи |
| `report.md`, `handoff.md`, `evidence/` | worker | внутри task worktree |
| `.scrum/reviews/NN-<task>-r<n>.md` | reviewer | в worktree; рантайм копирует в main |
| `.scrum/reviews/NN-<task>-security-r<n>.md` | security-reviewer | для T2 |
| `.scrum/sprints/NN/tasks/<id>/question.md` | worker | сигнал вопроса; рантайм переносит в `questions/` |
| `.scrum/questions/NN.md` | рантайм (по сигналу worker) | при вопросе |
| `.scrum/approvals/<task>.json` | `crew-loop approve` | human gate |
| `.scrum/upgrade-golden.json` | проект/владелец | golden-ожидания проектных блоков для `check-upgrade` |
| `/tmp` | никто как источник истины | запрещено |

## `.scrum/loop.json`

Схема и значения по умолчанию — в `CONFIG.md`. Минимальный пример:

```json
{
  "schema": 1,
  "commands": {
    "verify": "pnpm verify",
    "verifyT0": "pnpm typecheck",
    "redProbe": "pnpm exec vitest run {files}"
  },
  "agent": {
    "adapter": "opencode",
    "opencode": { "workerModel": null, "reviewerModel": null }
  }
}
```

## `.scrum/state.json`

Расширяет существующую схему scrum-crew обратно совместимо.

```json
{
  "schema": 1,
  "phase": "BUILDING",
  "sprint": 3,
  "cycle": 1,
  "updated_at": "2026-12-18T10:00:00.000Z",
  "stop": false,
  "human_gate": null,
  "notes": "Заполняется рантаймом во время run.",
  "active_run": "run-20261218100000-ab12cd",
  "last_run": "run-20261218100000-ab12cd"
}
```

Поля `active_run`, `last_run` необязательны для старых файлов. Рантайм
выставляет `phase: BUILDING` при старте рана и не закрывает спринт сам.
`human_gate` содержит массив gate-строк при паузе на human gate, иначе
`null`. `stop` равен `true` только у остановленного рана.

## `.scrum/board.json`

```json
{
  "schema": 1,
  "updated_at": "2026-12-18T10:00:00.000Z",
  "tasks": [
    {
      "id": "03.2",
      "title": "Checkout API",
      "status": "ready",
      "sprint": 3,
      "owner": null,
      "brief": "sprints/03/tasks/03.2/brief.md",
      "depends_on": ["03.1"],
      "pr": null,
      "branch": null,
      "reason": null
    }
  ]
}
```

- `brief` — путь относительно `.scrum/` или путь от корня, начинающийся с
  `.scrum/`.
- Порядок массива `tasks` задаёт приоритет выбора.
- `depends_on` — задачи, которые должны быть `done`.
- Рантайм меняет `status`, `owner` (шляпа роли из brief), `branch`, `pr`,
  `reason`, `question` (ссылка на `.scrum/questions/NN.md`), `updated_at`.
- Статусы: `ready`, `claimed`, `in_progress`, `changes_requested`, `in_review`,
  `approved`, `merging`, `merged`, `done`, `deferred`, `blocked`.

## `.scrum/budget.json`

Совместим с шаблоном scrum-crew; рантайм добавляет `updated_at`, `by_task`,
`run`, `usage_missing`.

```json
{
  "schema": 1,
  "updated_at": "2026-12-18T10:00:00.000Z",
  "sprint_limit_usd": null,
  "sprint_limit_tokens": null,
  "spent_usd": 0.015,
  "spent_tokens": 150,
  "by_role": {},
  "by_task": {
    "03.2": { "tokens": 150, "cost_usd": 0.015 }
  },
  "policy": {
    "soft_stop_at": 0.7,
    "finish_only_at": 0.9,
    "hard_stop_at": 1
  },
  "run": "run-20261218100000-ab12cd",
  "usage_missing": false
}
```

`spent_*` отражают текущий ран. Если адаптер не вернул usage, `usage_missing:
true`, а стоимостный и токенный лимиты не блокируют запуск.

## `.scrum/events.jsonl`

Одна строка — один JSON-объект. Поля обязательны:

```json
{"ts":"2026-12-18T10:15:00.000Z","run":"run-20261218101500-ab12cd","task":"03.2","type":"verify_passed","actor":"runtime","data":{"attempt":1,"command":"pnpm verify"}}
```

- `run` — id рана или `null` для команд вне рана.
- `task` — id задачи или `null`.
- `actor` — всегда `runtime`.
- `data` — объект с деталями события.

Типы событий: `run_started`, `run_resumed`, `task_picked`, `attempt_started`,
`worker_finished`, `red_probe_passed`, `red_probe_failed`, `verify_passed`,
`verify_failed`, `review_started`, `review_verdict`, `review_invalidated`, `pr_opened`, `pr_updated`,
`checks_passed`, `checks_failed`, `checks_pending`, `merged`, `task_done`, `paused`,
`run_finished`, `run_stopped`, `stop_requested`, `limit_reached`, `limit_extended`, `deferred`,
`escalated`, `budget_warning`, `budget_paused`, `question_asked`,
`question_answered`, `human_gate_requested`, `human_gate_approved`,
`cleanup_failed`.

`review_started` и `review_verdict` дополнительно содержат `head` (полный
SHA), `scope: "full" | "delta"`, `previousHead` (если есть), `deltaLines` и
краткую статистику. `review_verdict` также содержит `role`
(`reviewer`/`security`), `reviewer` (id агента), `model`, `blocking`
(число), `severity: { P0, P1, P2, P3 }`, `durationMs` и `usage` этого
вызова (`{ tokens, costUsd }` или `null`). Старые читатели используют
прежние `security`, `verdict`, `round`, `blocking` и `artifact`.
`review_invalidated` фиксирует расхождение отревьюенного и текущего
содержимого (`expectedHead`, `currentHead`, `reason`). Старые события без
новых полей принимаются и учитываются метриками как неполные.

Старые строки без `run`, `actor`, `data` принимаются валидатором как
legacy-события. Недописанный хвост последней строки без перевода строки
отбрасывается при следующей записи; целая строка с битым JSON — ошибка
валидации.

## Логи шагов агентов

Логи лежат в `.scrum/runs/<run-id>/<task>/`; имя шага — `key` из
`run.currentStep.key` с заменой символов вне `[A-Za-z0-9._-]` на `-`
(например, `worker:1` → `worker-1.stdout.jsonl`). `runProcess` создаёт и
усекает `stdoutPath`/`stderrPath` до запуска дочернего процесса и пишет
каждый чанк сырых байтов сразу, не дожидаясь выхода. В памяти stdout
по-прежнему ограничен `maxBufferBytes`; файл лога получает весь поток.

Логи не коммитятся (`.scrum/runs/` в `.git/info/exclude`) и могут содержать
промпты и вывод инструментов. `crew-loop ui` читает только хвост лога
текущего шага агента (не больше 64 КБ) и отдаёт в браузер нормализованные
действия без сырых данных.

## `.scrum/runs/<run-id>/run.json`

```json
{
  "schema": 1,
  "id": "run-20261218100000-ab12cd",
  "sprint": 3,
  "status": "paused",
  "createdAt": "2026-12-18T10:00:00.000Z",
  "updatedAt": "2026-12-18T10:05:00.000Z",
  "baseRef": "origin/main",
  "baseSha": "abc123...",
  "taskId": "03.2",
  "phase": "WORKING",
  "attempt": 1,
  "reviewRound": 0,
  "ciRedCycles": 0,
  "workerSession": "ses_...",
  "reviewerSession": null,
  "securitySession": null,
  "currentStep": {
    "name": "worker:worker:1",
    "key": "worker:1",
    "startedAt": "2026-12-18T10:04:00.000Z"
  },
  "pause": {
    "reason": "question",
    "taskId": "03.2",
    "questionId": "01"
  },
  "usage": {
    "tokens": 1200,
    "costUsd": 0.02,
    "taskTokens": 1200,
    "taskCostUsd": 0.02,
    "byTask": { "03.2": { "tokens": 1200, "costUsd": 0.02 } },
    "byRole": { "worker": { "tokens": 1000, "costUsd": 0.015 }, "reviewer": { "tokens": 200, "costUsd": 0.005 } },
    "sessions": { "ses_worker": { "tokens": 1000, "costUsd": 0.015 } },
    "usageMissing": false
  },
  "processedTasks": [],
  "stopReason": null,
  "lastError": null,
  "pendingAnswer": null,
  "resumeAfterQuestion": false,
  "maxTasks": null,
  "taskStartedAt": "2026-12-18T10:01:00.000Z",
  "pr": null,
  "branch": "task/03.2-checkout-api",
  "worktree": "/path/to/project/.worktrees/03.2-checkout-api",
  "configHash": "..."
}
```

Статусы рана: `running`, `paused`, `stopped`, `finished`, `escalated`,
`failed`. Причины паузы: `human_gate`, `question`, `budget`, `attempts`,
`review_rounds`, `ci_red`, `ci_pending`, `task_timeout`, `error`, `stopped`. Дополнительные
поля `byTask`, `currentStep`, `pause`, `usage` всегда присутствуют в файле,
созданном рантаймом. `usage.sessions` — необязательный словарь накопленного
usage по session id: он нужен, чтобы при возобновлении сессии вычитать
базу из `session export` и добавлять только прирост; старые `run.json`
читаются без него. В `run.json.merge` хранится `reviewHead` — SHA, на
котором было выдано APPROVE; новый рантайм не переиспользует намерение merge
для другого head. `taskActiveMs`/`taskActiveSince` хранят активное время
текущей задачи (пауза обнуляет `taskActiveSince`), `extensions` — явные
продления лимитов (`attempts`, `reviewRounds`, `ciRedCycles`, `windows`),
выданные ручным `resume`/`answer`. События `run_resumed` и `limit_extended`
содержат причину продления и выданные значения.

## `brief.md`: YAML frontmatter

Runtime требует YAML frontmatter в начале `brief.md`. Тело остаётся
человеческим брифом по шаблону scrum-crew.

```markdown
---
task: "03.2"
sprint: 3
slug: "checkout-api"
tier: T1
change: "03-checkout-api"
role: "backend"
skills:
  - "tdd"
owns:
  - "apps/api/src/checkout/"
  - "apps/api/tests/checkout/"
human_gates: []
---

# Brief: Task 03.2 — Checkout API
```

| Поле | Тип | Правило |
|---|---|---|
| `task` | string | совпадает с `id` в `board.json` |
| `sprint` | integer | совпадает с `--sprint` |
| `slug` | string | `^[a-z0-9][a-z0-9-]*$`, входит в имя ветки |
| `tier` | T0 / T1 / T2 | T1/T2 требуют RED-пробу и тесты в diff |
| `change` | string | id OpenSpec change или `No spec change: <причина>` |
| `role` | slug | шляпа из `references/roles.md`; обязательна для новых `ready`-задач, старые done/архивные brief'ы совместимы без неё |
| `skills` | string[] | необязательный список навыков/инструментов |
| `owns` | string[] | непустой список; путь файла или каталог с `/` на конце, допустимы `*` и `?` |
| `human_gates` | string[] | например `concept`, `prod`, `secrets`, `security`, `external`; можно опустить |

`owns` проверяется по всем изменённым путям задачи. Task-артефакты
`.scrum/sprints/NN/tasks/<id>/**` разрешены всегда и не требуют записи в
`owns`.

## `report.md`, `handoff.md`, `evidence/`

- `report.md` и `handoff.md` должны существовать и быть непустыми.
- `evidence/` должна содержать хотя бы один непустой файл.
- Рантайм сам пишет `evidence/verify-<attempt>.txt`,
  `evidence/verify-merge-<round>.txt` и `evidence/red-<attempt>.txt`.
- Содержимое `report.md`/`handoff.md` не парсится: доказательством служат
  файлы, diff и exit code.

## Review frontmatter

Review-файл создаёт reviewer в worktree. Рантайм парсит его строгим
YAML-подходом, валидирует и копирует в `.scrum/reviews/`.

```markdown
---
task: "03.2"
verdict: REQUEST_CHANGES
pr: null
round: 1
reviewer: "scrum-reviewer"
head: "0123456789abcdef0123456789abcdef01234567"
blocking:
  - severity: P1
    file: apps/api/src/checkout/handler.ts:42
    finding: "Authz check missing for another user's order"
---

# Review

Тело ревью.
```

| Поле | Тип | Правило |
|---|---|---|
| `task` | string | id задачи |
| `verdict` | `APPROVE` / `REQUEST_CHANGES` | только эти значения |
| `pr` | integer / `null` | `null` до создания PR и в local-режиме; если задан — совпадает с PR |
| `round` | integer ≥ 1 | совпадает с текущим раундом |
| `reviewer` | string | совпадает с настроенным агентом |
| `head` | string | полный 40-символьный git SHA проверенного HEAD; обязателен для новых ревью, допускается отсутствие только для legacy-файлов при `close` |
| `blocking` | массив объектов | `severity` P0–P3, `file`, `finding` |

Правила:

- `APPROVE` требует пустой `blocking`.
- `REQUEST_CHANGES` требует 1–3 находки; `P3` не может быть блокирующей.
- Неизвестные ключи frontmatter отклоняются.
- Рантайм проверяет `head` на момент ревью, пишет его в события, сверяет
  review и security-review между собой и не мержит APPROVE, если содержимое
  задачи изменилось после ревью (включая rebase с другим diff или изменение
  кода во время merge-verify). При расхождении задача возвращается в `FIXING`.
- `close` принимает legacy-ревью без `head` с предупреждением, только если
  события `review_verdict` для него не содержат `head`; при наличии `head`
  проверяется совпадение с passing verify-evidence и событиями.
- Для T2 нужны оба файла: обычный review и
  `.scrum/reviews/NN-<task>-security-r<n>.md` от security-reviewer. Оба
  должны быть `APPROVE` до merge.
- PR создаётся после ревью, поэтому `pr: null` является нормальным
  значением. Связь с PR фиксируется в `board.json`, `run.json` и событии
  `pr_opened`; файл ревьюера рантайм не переписывает.

## `question.md` и `.scrum/questions/NN.md`

Контракт один: worker пишет временный
`.scrum/sprints/NN/tasks/<id>/question.md` в worktree только как сигнал.
Рантайм присваивает следующий номер `NN`, санитизирует и пишет канонический
`.scrum/questions/NN.md` с контекстом и секцией `## Ответ`, удаляет
worktree-файл, сохраняет ссылку `.scrum/questions/NN.md` в `board.json`
(поле `question`) и событии `question_asked` и ставит ран на паузу.
`crew-loop answer NN --text "..."`:

1. дописывает ответ в `.scrum/questions/NN.md`;
2. сохраняет `pendingAnswer` и `resumeAfterQuestion: true` в `run.json`;
3. добавляет событие `question_answered`;
4. продолжает ран той же попыткой и сессией worker с ответом в prompt.

## Approval-файл

`crew-loop approve <task-id>` пишет `.scrum/approvals/<task>.json`:

```json
{
  "task": "03.2",
  "gates": ["concept"],
  "approvedAt": "2026-12-18T11:00:00.000Z",
  "approvedBy": "local-user",
  "reason": "accepted"
}
```

Пока для каждого gate из `brief.md` нет записи в `gates`, задача не
захватывается. Рантайм не проходит human gates самостоятельно.

## `.scrum/README.md`

Карта входа содержит машиночитаемый комментарий и человеческий снимок:

```markdown
<!-- crew-loop:map {"phase":"BUILDING","sprint":3,"active_tasks":["03.2"],"active_run":"run-..."} -->

- Phase: BUILDING
- Sprint: 03
- Active tasks: 03.2
```

`validate` сверяет `phase`, `sprint` и активные задачи с `state.json` и
`board.json`, а также проверяет все относительные markdown-ссылки. Старый
формат без комментария поддерживается: поля читаются из строк `- Phase:`,
`- Sprint:`, `- Active tasks:`.

## События и артефакты

Имя review-файла: `NN-<task>-r<n>.md`; security-вариант:
`NN-<task>-security-r<n>.md`. Worktree задачи:
`<git.worktreeDir>/<task-id>-<slug>`. Ветка:
`<git.branchPrefix><task-id>-<slug>`. Ветка и worktree удаляются после
merge; durable-артефакты остаются в `.scrum/sprints/NN/tasks/<id>/` и
`.scrum/reviews/`.

## История для локального интерфейса

`GET /api/history` и `GET /api/history?run=<id>` — производные данные только
для чтения. Они собираются из `events.jsonl` и `runs/*/run.json` (плюс
`state.json`, `board.json`, brief) и не являются новым источником истины;
интерфейс не пишет в `.scrum`. События без `run` и строки чужих запусков в
историю не попадают, битые строки пропускаются. Кеш сервера хранит
последние 20 000 событий и дочитывает файл при дозаписи.

## Строгий YAML-подминимум

Парсер поддерживает: вложенные map, списки скаляров, списки map,
однострочные массивы `[]`/`[a, b]`, строки в кавычках, числа, `true`, `false`,
`null`, комментарии `#`. Табуляция, дублирующиеся ключи, незакрытые кавычки
и неизвестные поля отклоняются.
