# Карта проекта

<!-- crew-loop:map {"phase":"INIT","sprint":null,"active_tasks":[],"active_run":null} -->

> **Context:** `status: active` · `updated: YYYY-MM-DD` · `owner: crew-loop` ·
> `sprint: —` · `links: [state](state.json) · [board](board.json) · [INDEX](../docs/tasks/INDEX.md)`

Карта входа — снимок и ссылки, не склад фактов. До run её готовит
планировщик, во время run обновляет только `crew-loop`, на границах
церемоний после run — SM.

## Сейчас

- Phase: INIT
- Sprint: —
- Next gate: Init
- Active tasks: —
- Active run: —

Goal и WIP находятся в `sprint.md` и `board.json`, а не копируются сюда.

## Начни здесь

На Init: state → board → `docs/concept/product.md` →
`docs/tasks/INDEX.md` → `docs/quality/dod.md` → `openspec/config.yaml`.
В спринте добавляются `sprint.md`, brief активной задачи и change.

1. [state.json](state.json) — phase, sprint, cycle, active run.
2. [board.json](board.json) — задачи, статус, PR, зависимости.
3. [sprint.md](sprints/NN/sprint.md) — Goal, PBI, trace, гейты.
4. [brief.md](sprints/NN/tasks/NN.1/brief.md) — AC, owns, evidence.
5. [change](../openspec/changes/NN-…/proposal.md) — поведение или
   `No spec change: <причина>`.
6. [DoD](../docs/quality/dod.md) — что считается Done.

## Что не читать

- `events.jsonl` как нарратив — только `tail`/`grep` по событию.
- `legacy/` — архив ручного режима до v0.8.0.
- Весь репозиторий «на всякий случай», чужие task-папки, `/tmp`, чат и
  логи сессий как источник истины.
- Копии метрик/размеров/API — читай источник.

## Правила карты

- Маркер `crew-loop:map` и строки Phase/Sprint/Active tasks должны
  совпадать с `state.json` и `board.json`.
- Устаревшая фаза, несовпадение или битая ссылка — провал
  `crew-loop validate`.
- Во время активного run карту не редактировать вручную.
- После `CLOSED` SM обновляет снимок и ставит `status: done` в шапке.
- Шаблон и подробности — `references/context.md`.
