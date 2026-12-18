# Карта проекта

<!-- crew-loop:map {"phase":"INIT","sprint":null,"active_tasks":[],"active_run":null} -->

> **Context:** `status: active` · `updated: YYYY-MM-DD` · `owner: crew-loop` ·
> `sprint: —` · links: [state](state.json) · [board](board.json) · [INDEX](../docs/tasks/INDEX.md)

Карта входа — снимок и ссылки, не склад фактов. До run её готовит
планировщик, во время run обновляет только `crew-loop`, на границах
церемоний после run — SM.

## Сейчас

- Phase: INIT
- Sprint: —
- Next gate: Init
- Active tasks: —
- Active run: —

## Начни здесь

1. [state.json](state.json) — phase, sprint, cycle, active run.
2. [board.json](board.json) — задачи, owner, PR, статус.
3. [product.md](../docs/concept/product.md) — Goal, пользователь, сценарий,
   метрика, non-goals.
4. [INDEX.md](../docs/tasks/INDEX.md) — направление и бэклог.
5. [dod.md](../docs/quality/dod.md) — что считается Done.
6. [openspec/config.yaml](../openspec/config.yaml) — конфигурация OpenSpec.

В спринте добавляются `sprints/NN/sprint.md`, brief активной задачи и
change. Goal и WIP живут в `sprint.md` и `board.json`.

## Что не читать

- `events.jsonl` как нарратив — только `tail`/`grep` по событию.
- `legacy/` — архив ручного режима до v0.8.0.
- Весь репозиторий «на всякий случай», `/tmp`, чат и логи сессий как
  источник истины.
- Чужие task-папки и старые спринты без причины.
- Копии метрик/размеров/API — читай источник.

## Правила карты

- Снимок и строки Phase/Sprint/Active tasks должны совпадать с
  `state.json` и `board.json`.
- Устаревшая фаза, несовпадение или битая ссылка — провал
  `crew-loop validate`.
- Во время активного run карту не редактировать вручную.
- Шаблон и подробности —
  `.opencode/skills/scrum-crew/references/context.md`.
