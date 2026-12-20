# Контекст и навигация

## Содержание

- Два уровня навигации + brief
- Карта спринта
- Что не читать
- Progressive disclosure
- Контекстный пакет (brief)
- Durable workspace
- Свежесть
- Генерируемые данные
- Сбои навигации


Агент носит карту, а не всю территорию. Контекст собирается
just-in-time: сначала точка входа, потом 3–5 ссылок под задачу. «Прочитай
весь репозиторий» — не бриф, а способ потерять контекст.

## Два уровня навигации + brief

```text
AGENTS.md                                  проект: правила, команды, инварианты
.scrum/README.md                           спринт: phase, sprint, active tasks
.scrum/sprints/NN/tasks/<id>/brief.md      задача: objective, AC, owns, evidence
```

- **Проект.** `AGENTS.md` (или `CLAUDE.md`) — стабильные правила, команды,
  границы.
- **Спринт.** `.scrum/README.md` — карта входа. До run её готовит
  планировщик, во время run обновляет только `crew-loop`, на границах
  церемоний после run — SM.
- **Задача.** `brief.md` — контекстный пакет. Субагент стартует с карты и
  брифа, а не с корня.

Вложенные entry-файлы (`apps/web/AGENTS.md`,
`packages/contracts/AGENTS.md`) допустимы только для подсистемы со
стабильными локальными правилами. Каждый — ≤ 1 экрана, ссылается вверх на
`.scrum/README.md`, не дублирует корневой `AGENTS.md`.

## Карта спринта

`.scrum/README.md` — роутер и снимок. Рантайм пишет карту в формате:

```markdown
<!-- crew-loop:map {"phase":"BUILDING","sprint":3,"active_tasks":["03.2"],"active_run":"run-..."} -->

- Phase: BUILDING
- Sprint: 03
- Active tasks: 03.2
- Active run: run-...
```

Рядом — ссылки на `state.json`, `board.json`, `sprint.md`, brief активной
задачи, DoD и `AGENTS.md`. Goal и WIP живут в `sprint.md` и `board.json`,
а не копируются в карту.

Правила:

- До run карту создаёт или обновляет планировщик; во время run — только
  рантайм; после run на границах церемоний — SM.
- Устаревшая фаза, несовпадение с `state.json`/`board.json` или битая
  ссылка — провал `crew-loop validate`.
- При конфликте источник истины — `state.json`/`board.json`; карта
  правится сразу после завершения активного run.
- Шаблон — `assets/context.md`.

## Что не читать

- `events.jsonl` как нарратив — только `tail`/`grep` по событию.
- Весь репозиторий, чужие task-папки, старые спринты и `/tmp`/чат.
- `legacy/` — архив ручного режима до v0.8.0; не читать и не следовать.
- Копии метрик, размеров, API и сгенерированных данных — читай источник.

## Progressive disclosure

1. **Карта** — `.scrum/README.md`.
2. **Спринт** — `sprint.md`, `state.json`, `board.json`.
3. **Задача** — `brief.md`, change/proposal, контракты, DoD.
4. **Детали** — исходники, тесты, evidence, логи — только под конкретный
   AC или блокер.

Не поднимай уровень 4, пока не прочитан уровень 3. Если бриф требует
«прочитать всё» — это дефект брифа: верни его планировщику.

## Контекстный пакет (brief)

Фиксированные поля и шаблон — `assets/brief.md`. YAML frontmatter —
машинный контракт рантайма:

```yaml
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
human_gates: []
---
```

Без валидного frontmatter задача не выбирается. `role` — slug карточки из
`references/roles.md`; для новых `ready`-задач поле обязательно, старые
done/архивные brief'ы без него остаются совместимыми. `skills` —
необязательный список навыков. Тело brief содержит objective, AC,
контракты, non-goals, output format, tools/sources, evidence, stop
conditions и read-back.

## Durable workspace

- Каноническая папка задачи — `.scrum/sprints/NN/tasks/<id>/`: `brief.md`,
  `report.md`, `handoff.md`, `evidence/`.
- Во время run worker и reviewer работают в task worktree; после каждого
  шага рантайм сохраняет чекпоинт в
  `.scrum/runs/<run-id>/checkpoints/<task>/`. После merge артефакты
  попадают в основной `.scrum/sprints/NN/tasks/<id>/`.
- `/tmp`, чат и логи сессий — не источник истины.
- Task worktree и ветка удаляются после merge; durable-артефакты остаются.

## Свежесть

Каждый артефакт и док носят контекстную шапку:

```markdown
> **Context:** `status: active` · `updated: 2026-11-28` · `owner: SM` ·
> `sprint: 03` · `task: 03.2` · `change: checkout` ·
> links: [sprint](../sprint.md) · [board](../../board.json)
```

| Статус | Значение |
|---|---|
| `plan` | написано до реализации; не текущая правда |
| `active` | в работе или текущая правда |
| `done` | смержено, проверено, закрыто |
| `superseded` | заменено; ссылка на замену обязательна |

- `plan` → `active` переводит PR реализации; `done` — после merge/verify.
- **Host-файл** — единственное место, где факт записан; README, sprint,
  review и PR ссылаются на него.
- Дрейф: старые имена, будущее как текущее, обещание теста без ссылки,
  расхождение кода и чистовика, скопированные метрики/API. Проверка — в
  ревью и `references/openspec.md`.

## Генерируемые данные

Размеры, метрики, списки API, число тестов и покрытие — из одного
источника. В доке — ссылка на источник и команду, а не копия числа.

## Сбои навигации

Симптомы и действия — в `references/failure-modes.md`: ephemeral brief,
lost session, stale doc, one-file notes, comments claiming coverage,
reviewer reconstructing from logs, over-parallelization.
