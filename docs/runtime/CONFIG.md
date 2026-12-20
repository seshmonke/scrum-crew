# Конфигурация `.scrum/loop.json`

Файл — JSON, `schema: 1`. Неизвестные ключи отклоняются. Частичный конфиг
сливается с дефолтами; массивы заменяются целиком. Полный пример —
`.opencode/skills/scrum-crew/runtime/examples/loop.json`.

## `schema`

| Ключ | Тип | Дефолт | Значение |
|---|---|---|---|
| `schema` | integer | `1` | версия формата |

## `commands`

| Ключ | Тип | Дефолт | Значение |
|---|---|---|---|
| `verify` | string \| null | `null` | полный гейт проекта; обязателен для `validate` |
| `verifyT0` | string \| null | `null` | облегчённый гейт для T0; если `null`, используется `verify` |
| `setup` | string[] | `[]` | команды подготовки в свежем worktree, выполняются по порядку до worker |
| `redProbe` | string \| null | `null` | команда RED-пробы; `{files}` заменяется на shell-quoted список тестовых файлов; обязательна для T1/T2 |

Переменная `CREW_LOOP_TEST_FILES` дополнительно содержит тестовые файлы через
пробел. Команда RED-пробы должна завершиться ненулевым кодом на базовом
коммите; нулевой код означает провал гейта.

## `limits`

| Ключ | Тип | Дефолт | Значение |
|---|---|---|---|
| `maxAttempts` | integer > 0 | `3` | максимум запусков worker на задачу, включая исправления |
| `maxReviewRounds` | integer > 0 | `3` | максимум раундов ревью |
| `maxTaskMinutes` | number > 0 | `60` | лимит активного времени задачи; паузы и ожидание владельца не учитываются, ручной `resume`/`answer` открывает новое окно |
| `commandTimeoutMinutes` | number > 0 | `30` | таймаут `verify`, setup, RED-пробы и OpenSpec |
| `maxTaskTokens` | number ≥ 0 \| null | `null` | лимит токенов на задачу; `0` запрещает траты и останавливает ран до первого агентного шага |
| `maxRunTokens` | number ≥ 0 \| null | `null` | лимит токенов на ран; `0` запрещает траты и останавливает ран до первого агентного шага |
| `maxTaskCostUsd` | number ≥ 0 \| null | `null` | лимит стоимости на задачу, USD; `0` запрещает траты |
| `maxRunCostUsd` | number ≥ 0 \| null | `null` | лимит стоимости на ран, USD; `0` запрещает траты |
| `pauseAtBudgetRatio` | number (0, 1] | `0.9` | доля лимита, при достижении которой ран ставится на паузу |
| `maxCiRedCycles` | integer > 0 | `2` | сколько раз красный CI возвращает задачу в FIXING до остановки; каждый автоматический CI-цикл добавляет отдельные attempt и review round, ручной `resume` после `ci_red` явно добавляет ещё один цикл |

Лимиты проверяются до и после агентного шага. Дополнительно учитываются
`sprint_limit_tokens`/`sprint_limit_usd` из `.scrum/budget.json`; расход по
ролям пишется в `budget.json.by_role` и `run.json.usage.byRole`. При
отсутствии usage от адаптера токенные и стоимостные лимиты не применяются;
пишется `budget_warning` и `usage_missing: true`.

## `wip`

| Ключ | Тип | Дефолт | Значение |
|---|---|---|---|
| `limit` | integer > 0 | `1` | одновременно активных задач в рантайме; рантайм последовательный |
| `ceiling` | integer > 0, ≤ 6, ≥ `limit` | `2` | жёсткий потолок WIP |

Если в `board.json` уже есть активная задача при выборе новой, ран
останавливается с причиной `active_tasks_exist`.

## `onLimit`

| Ключ | Тип | Дефолт | Значение |
|---|---|---|---|
| `onLimit` | `"pause"` \| `"defer"` | `"pause"` | поведение при исчерпании попыток, раундов ревью, CI-циклов или времени задачи |

`pause` оставляет ран на паузе для человека. `defer` переводит задачу в
`deferred`, очищает worktree и переходит к следующей готовой задаче.

## `review`

| Ключ | Тип | Дефолт | Значение |
|---|---|---|---|
| `review.rereviewScope` | `"delta"` \| `"full"` | `"delta"` | режим раундов ≥ 2: проверять только дельту и прошлые находки или весь diff |
| `review.fullRereviewThresholdLines` | integer ≥ 0 | `600` | если `deltaLines` (additions + deletions по code/test из `gates.sizePolicy`) больше порога, автоматически выполняется полное ревью; `0` — любая ненулевая дельта |

Первый раунд всегда полный. Fallback на полное ревью также происходит при
`rereviewScope: "full"`, отсутствии/невалидности прошлого артефакта или
`head`, legacy-ревью без `head` и если прошлый `head` не является предком
текущего. Security-reviewer работает в том же режиме по своим прошлым
security-артефактам. Дефолт не ломает старые `.scrum/loop.json`: ключи
необязательны. Проект может вернуть прежнее поведение через
`"rereviewScope": "full"`.

## `agent`

| Ключ | Тип | Дефолт | Значение |
|---|---|---|---|
| `agent.adapter` | `"opencode"` \| `"fake"` | `"opencode"` | реализация AgentRunner |
| `agent.opencode.binary` | string | `"opencode"` | путь к CLI OpenCode |
| `agent.opencode.mode` | `"run"` | `"run"` | транспорт; `serve` отклоняется |
| `agent.opencode.workerAgent` | string | `"scrum-worker"` | id агента worker |
| `agent.opencode.reviewerAgent` | string | `"scrum-reviewer"` | id агента reviewer |
| `agent.opencode.securityReviewerAgent` | string | `"scrum-security-reviewer"` | id security-reviewer |
| `agent.opencode.workerModel` | string \| null | `null` | модель worker в формате `provider/model#variant`; передаётся явно через `--model` |
| `agent.opencode.reviewerModel` | string \| null | `null` | модель reviewer |
| `agent.opencode.securityReviewerModel` | string \| null | `null` | модель security-reviewer |
| `agent.fake.scenarioFile` | string \| null | `null` | JSON-сценарий fake-адаптера; обязателен для `adapter: "fake"` |

OpenCode всегда запускается с `--standalone --archived --format json --auto`.
Режим `serve` не поддерживается и отклоняется валидатором.

## `git`

| Ключ | Тип | Дефолт | Значение |
|---|---|---|---|
| `git.baseBranch` | string | `"main"` | базовая ветка |
| `git.branchPrefix` | string | `"task/"` | префикс ветки задачи |
| `git.worktreeDir` | string | `".worktrees"` | относительный каталог worktree внутри репозитория |
| `git.remote` | string \| null | `"origin"` | remote для fetch/push; `null` — локальный режим без remote |

Имя ветки: `<branchPrefix><task-id>-<slug>`. Worktree:
`<worktreeDir>/<task-id>-<slug>`.

## `github`

| Ключ | Тип | Дефолт | Значение |
|---|---|---|---|
| `github.enabled` | boolean | `false` | `true` — режим PR через GitHub; `false` — локальный squash-merge |
| `github.binary` | string | `"gh"` | путь к GitHub CLI |
| `github.mergeStrategy` | `"squash"` | `"squash"` | поддерживается только squash |
| `github.waitChecks` | boolean | `true` | ждать зелёные checks перед merge |
| `github.checkTimeoutMinutes` | number > 0 | `30` | таймаут ожидания checks |
| `github.checkPollSeconds` | number > 0 | `10` | интервал опроса `gh pr checks` |
| `github.reviewedLabel` | string | `"reviewed"` | метка, которая ставится только при APPROVE; метка должна существовать |

Для `github.enabled: true` обязательны `git.remote` и авторизованный `gh`.
Force push не используется: локальная ветка rebase-ится до первого push;
если ветка уже опубликована, base вливается в неё обычным merge-коммитом,
а итоговый merge в main — squash.

## `openspec`

| Ключ | Тип | Дефолт | Значение |
|---|---|---|---|
| `openspec.enabled` | `"auto"` \| `true` \| `false` | `"auto"` | `auto` — использовать, если есть каталог `openspec/`; `false` — не вызывать |
| `openspec.binary` | string | `"openspec"` | путь к CLI OpenSpec |

Если `brief.md` содержит id change (не `No spec change`), рантайм выполняет
`openspec validate <change> --strict --json` в worktree перед worker.
`validate` требует OpenSpec ≥ 2.2, когда OpenSpec включён.

## `gates`

| Ключ | Тип | Дефолт | Значение |
|---|---|---|---|
| `gates.maxPrAdditions` | integer > 0 | `1200` | жёсткий максимум добавленных строк code+tests по манифесту `sizePolicy`; для кодовых T2 рекомендуется стремиться к 400–600 строкам |
| `gates.sizePolicy.include` | string[] | `["**"]` | glob-пути production-кода и тестов, входящие в лимит |
| `gates.sizePolicy.exclude` | string[] | `["docs/**", ".scrum/**", "openspec/**", "apps/api/drizzle/meta/**", "**/pnpm-lock.yaml", "**/package-lock.json", "**/yarn.lock", "**/*.md"]` | glob-пути, не входящие в лимит: docs, evidence, openspec, generated drizzle snapshots, lockfiles, markdown |
| `gates.preflight.schemaPaths` | string[] | `["src", "packages/shared/src", "apps/api/src"]` | каталоги, в которых preflight ищет shared/API-схемы для полей AC и delta-спек |
| `gates.preflight.backlogPath` | string | `"docs/tasks/backlog.md"` | относительный путь к backlog для residual PBI |
| `gates.protectedPaths` | string[] | см. ниже | glob-пути, запрещённые в diff задачи |
| `gates.testPathPatterns` | string[] | `["**/*.test.*", "**/*.spec.*", "test/**", "tests/**", "**/__tests__/**"]` | как определять тестовые файлы в diff |
| `gates.redEvidenceTiers` | Tier[] | `["T1", "T2"]` | для каких Tier обязательны тесты и RED-проба |
| `gates.securityReviewTiers` | Tier[] | `["T2"]` | для каких Tier обязателен security-reviewer; по умолчанию два взгляда максимум — основной reviewer и security/a11y только для этих Tier |
| `gates.redProbeExpectedPattern` | string \| null | `null` | regex, который должен встретиться в выводе упавшей RED-пробы |

Политика размера — один манифест `sizePolicy` (include + exclude): файл
считается code+tests, только если совпал с `include` и не совпал с
`exclude`. По умолчанию `include` — `["**"]`, поэтому проекты с `src/`
или другим layout не отключают лимит молча; исключены `openspec/**`,
docs, markdown, evidence `.scrum/**`, generated drizzle snapshots и
lockfiles. Если политика не матчит ни одного файла репозитория,
`validate` падает с ошибкой. Старый ключ `sizeExemptPaths` принимается
только при загрузке как миграция в `sizePolicy.exclude`; новые конфиги
должны использовать `sizePolicy`.

Preflight ищет поля AC/delta-спек в каталогах
`gates.preflight.schemaPaths` и residual PBI — в
`gates.preflight.backlogPath`. Настройте пути под layout проекта, если
схемы лежат вне `src/`, `packages/shared/src` и `apps/api/src`.

Дефолтные `protectedPaths`:

```json
[
  ".scrum/state.json",
  ".scrum/board.json",
  ".scrum/events.jsonl",
  ".scrum/budget.json",
  ".scrum/README.md",
  ".scrum/loop.json",
  ".scrum/STOP",
  ".scrum/locks/**",
  ".scrum/runs/**",
  ".scrum/reviews/**",
  ".scrum/questions/**",
  ".scrum/approvals/**",
  ".scrum/sprints/**/tasks/**/question.md",
  "openspec/specs/**",
  ".opencode/agents/**",
  ".opencode/skills/**",
  ".env",
  ".env.*",
  "**/.env",
  "**/.env.*",
  "**/*.pem",
  "**/id_rsa"
]
```

Task-артефакты `.scrum/sprints/NN/tasks/<id>/**` разрешены и не требуют
записи в `owns`. Файл `question.md` worker создаёт как сигнал; рантайм
переносит вопрос в `.scrum/questions/` и удаляет файл до коммита.

## Слияние и валидация

- Частичный объект дополняется дефолтами рекурсивно.
- Массивы заменяются целиком.
- `null` допустим только для nullable-полей (`verifyT0`, `redProbe`,
  модели, лимиты бюджета, `git.remote`, `scenarioFile`,
  `redProbeExpectedPattern`).
- Ключи `review.*` необязательны; старые конфиги без них получают
  `rereviewScope: "delta"` и порог `600`.
- Неизвестный ключ — ошибка загрузки.
- Ошибка типа — ошибка загрузки.
- Все ошибки перечисляются в `crew-loop validate`.
