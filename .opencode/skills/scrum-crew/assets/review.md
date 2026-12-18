# Review: Спринт NN

> **Context:** `status: active` · `updated: YYYY-MM-DD` · `owner: SM/PO` ·
> `sprint: NN` · `task: —` · `change: —` ·
> links: [README](../README.md) · [board](../board.json) · [sprint](sprint.md)

Шаблон обзора спринта — `.scrum/sprints/NN/review.md`. Это церемония после
run, а не task-review рантайма. Task-review артефакты лежат в
`.scrum/reviews/NN-<task>-r<n>.md` (и
`NN-<task>-security-r<n>.md` для T2).

## Инкремент

- Sprint Goal:
- Done-задачи (из `board.json`):
- PR/merge:
- Preview:

Демо только Done-инкремента на preview.

## Демо-сценарий

1. …
2. …

## Проверка задач

- [ ] У Done-задач есть APPROVE в `.scrum/reviews/` (для T2 — и
      security-APPROVE).
- [ ] Нет открытых blocking-находок.
- [ ] Evidence и trace доступны по ссылкам.
- [ ] `verify` зелёный на main.

## Drift check

- [ ] Нет старых имён/путей/API.
- [ ] Доки не описывают будущее как текущее (`status: plan`).
- [ ] Обещание теста = ссылка на тест.
- [ ] Код и чистовик совпадают.
- [ ] Для пользовательских текстов — Copywriter review и
      `scripts/slop-check.sh`.
- [ ] Мотив и слова-подписи не повторяют предыдущие тексты;
      `scripts/motif-check.sh` чист.
- [ ] Метрики/размеры/API не скопированы, а взяты из источника.
- [ ] В PR — host-doc обновлён или `No doc change: <причина>`.
- [ ] Trace task → change → PR → review → evidence → status полон и
      синхронизирован SM из `board.json` и `events.jsonl`.

## Вердикты специалистов

- QA:
- Security:
- Perf:
- A11y:
- Design:
- Copywriter:
- User Proxy (hypothesis):

## Решение PO

ACCEPT / REJECT

Причина:

## Новые задачи

- [ ] P1. … (источник: review, task <id>)
