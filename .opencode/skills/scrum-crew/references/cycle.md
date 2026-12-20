# Цикл: церемонии и шаги

## Содержание

- Файл спринта
- Планирование
- Сборка через crew-loop
- Дейлик
- Обзор спринта
- Ретро
- Закрытие
- Бриф и передача

Шаблоны — в `assets/`. Сборку задач исполняет `crew-loop`; этот файл
описывает планирование и церемонии вокруг него.

## Файл спринта

`.scrum/sprints/NN/sprint.md` по шаблону `assets/sprint.md`: Goal, PBI,
`Change:`, `owns:`, trace, гейты, риски, ход фаз, итоги.

Рядом — `.scrum/README.md` и `tasks/<id>/` с brief/report/handoff/evidence.
`INDEX.md` ссылается на файл спринта; старые `docs/tasks/NN-*.md` — история.
После закрытия файл остаётся историей.

## Планирование

0. PO: Tier T0/T1/T2 до оценки и change; сомнение T1/T2 → T2.
1. PO: цель направления + порядок бэклога.
2. Sprint Goal — один наблюдаемый исход.
3. PO + Architect: затронутые capability.
4. Change на каждый behavior-changing PBI.
5. QA: ATDD happy/error до кода; White Hacker: abuse cases; Architect:
   контракт; для T2 — threat model; DevSecOps: SLO/бюджет; Designer: UX;
   Copywriter: голос и сообщения.
6. Оценка t-shirt; проверка, что влезает в 4–6 циклов.
7. SM: `.scrum/sprints/NN/sprint.md` + строка в `INDEX.md` +
   `.scrum/README.md` (phase `PLANNING/READY`, ссылки).
8. `openspec validate <change> --strict` по каждому change.
9. Записать риски, зависимости, `owns:`.
10. На задачу — durable-папку и `brief.md` по `assets/brief.md` с YAML
    frontmatter (`task`, `sprint`, `slug`, `tier`, `change`, `role`,
    `owns`, `human_gates`; `skills` — при необходимости). `role` —
    машиночитаемая карточка из `references/roles.md`, обязательна для
    новых `ready`-задач; рантайм передаёт её worker'у.
11. В `board.json` выставить задачам `status: "ready"`, `sprint`, `brief`,
    `depends_on`. Порядок массива задач — приоритет выбора.
12. Проверить `crew-loop validate` и
    `crew-loop run --sprint N --dry-run`. Preflight ловит пересечение
    `owns:` с `protectedPaths`, поля AC/спеки без shared/API-схемы (нужен
    явный `Residual PBI: PBI-…` с owner и сроком в backlog), потребителей
    контракта вне `owns:` и жёсткие даты в time-dependent тестах.

Выход: Goal, Sprint Backlog, changes, риски, evidence-формат, brief'ы,
готовая доска. T0: TDD/ATDD/e2e/archive не применяются; `verify` +
проверка ссылок/фактов. Направление пусто — стоп и вопрос.

Если PBI меняет текст, лендинг, UI или письма — Copywriter в planning.
Если PBI касается запуска, каналов, поддержки или легала — активировать
on-demand шляпу только на этот PBI: Growth/Content, Support/Community или
Legal/Privacy. Они не входят в дейли и не имеют своего бэклога. Legal
может наложить вето на релиз.

## Сборка через crew-loop

После планирования сборка запускается только командой рантайма:

```bash
crew-loop run --sprint N
```

Рантайм сам выбирает задачи, создаёт worktree, запускает worker и
reviewer, проверяет гейты, ведёт исправления, бюджет, merge train и
останавливается по лимитам или `.scrum/STOP`. Не дублировать его работу
вручную: не создавать worktree, не коммитить, не пушить и не мержить
параллельно.

Во время run не редактировать `state.json`, `board.json`, `events.jsonl`,
`budget.json`, `.scrum/README.md`, review-файлы и task worktree. Для
наблюдения использовать `crew-loop status`; после завершения run —
`board.json`, `.scrum/sprints/NN/tasks/<id>/` и `.scrum/reviews/`.

Если worker задал вопрос, он пишет временный `question.md` в task-папке;
рантайм переносит его в канонический `.scrum/questions/NN.md`, удаляет
временный файл, сохраняет ссылку в `board.json` и событиях и ставит ран на
паузу. Ответ — `crew-loop answer NN --text "..."`.
Human gates из `brief.md` закрываются `crew-loop approve <task-id>`.
Остановка — `crew-loop stop` или `.scrum/STOP`; продолжение —
`crew-loop resume`. Ручной `resume`/`answer` явно продлевает окно активного
времени и нужный лимит, пишет причину в события, а номера попыток и
review-раундов остаются монотонными. Подробности — `runtime/README.md` и
`docs/runtime/OPERATIONS.md`.

## Дейлик

До синка — 3 строки в `daily.md` (`assets/daily.md`): сделано с evidence /
следующее / блокер. Синк 10 минут:

1. SM сверяет `.scrum/README.md` с `state.json`/`board.json`; битая ссылка
   или stale map — impediment. Во время активного run карту не править:
   сначала `crew-loop status`.
2. SM идёт по доске.
3. Говорят только WIP и блокеры.
4. Проверить brief/report/evidence у активных задач.
5. Решение: продолжить / перепланировать / эскалировать.
6. Записать impediments и план следующего цикла.

Запрещено: пересказ диффа, статус-отчёт, обсуждение вне Goal.

## Обзор спринта

Обзор — церемония после завершения run; он не заменяет task review
рантайма.

1. Демо только Done-инкремента на preview.
2. QA прогоняет ATDD-сценарий.
3. Reviewer-артефакты задач лежат в `.scrum/reviews/`:
   `NN-<task>-r<n>.md`; для Tier с security-review — `NN-<task>-security-r<n>.md`.
   Проверить наличие APPROVE, blocking и head; повторные раунды — delta по
   умолчанию.
4. Drift-проверка: старые имена, будущее как текущее, обещание теста без
   ссылки, код vs чистовик, `No doc change`, trace.
5. Специалисты — по строке: copy / design / security / perf / a11y.
6. User Proxy — гипотезы с пометкой.
7. SM синхронизирует trace-таблицу `sprint.md` с `board.json`,
   `events.jsonl` и review-артефактами.
8. PO — ACCEPT / REJECT с причиной.
9. Новые задачи — в бэклог.
10. Записать `.scrum/sprints/NN/review.md` по шаблону `assets/review.md`.

## Ретро

1. 3 что сработало, 3 что мешало.
2. 1–2 действия: что меняем, owner, когда проверим.
3. Проверить действия прошлого ретро.
4. Записать `assets/retro.md`; действия — в следующий спринт.

## Закрытие

0. Перед закрытием выполнить `crew-loop close --sprint N --dry-run`.
   Автоматически валидатор проверяет: done-задачи, `state.sprint`,
   `task_done` = board, durable-артефакты, passing verify evidence с
   `result: PASS`, `exit: 0` и `head`, review `task`/`round`/`reviewer` и
   APPROVE (+ security для T2), живой residual PBI для `[ ]` в `tasks.md`,
   ссылки и trace-таблицу. Любой `[ ]` без `PBI-…` с owner и сроком в
   backlog блокирует закрытие.
   Валидатор не запускает команды проекта: `verify` и
   `openspec validate --all --strict` — ручные гейты этапа закрытия.
1. Все задачи `[x]`; `verify` зелёный (ручной запуск).
2. `openspec validate --all --strict` и архив changes — ручной шаг
   отдельным PR.
3. Trace-таблица полна: task → change → PR → review → evidence → status.
4. Brief/report/handoff/evidence — в durable-папках; `/tmp` не использован.
5. Коммит закрытия → пуш → CI.
6. Красный CI — стоп, следующий спринт не начинать.
7. Вне активного run SM обновляет `state.json` → `CLOSED`, событие в
   `events.jsonl` (если применимо), `.scrum/README.md` → `CLOSED/done` и
   ссылку на итоговый `sprint.md`.
8. Debt: P3 имеют owner/срок; debt-бюджет записан.
9. Postmortem P0/P1: actions с owner/сроком; закрытие проверено.
10. Исключения закрыты или просрочены → P1-долг.
11. Следующий спринт — только по команде.

## Бриф и передача

- Бриф задачи — `assets/brief.md`, путь
  `.scrum/sprints/NN/tasks/<id>/brief.md`.
- Report worker'а — `assets/report.md`, путь `.../report.md`.
- Передача — `assets/handoff.md`, путь `.../handoff.md`.
- Task review — `assets/review-task.md`, путь
  `.scrum/reviews/NN-<task>-r<n>.md`.
- Вопрос владельцу — `.scrum/questions/NN.md`, который создаёт рантайм по
  сигналу worker.

```markdown
# Вопрос NN
## Контекст
## Вопрос (один, с вариантами)
## Рекомендация + trade-off
## Что заблокировано
```
