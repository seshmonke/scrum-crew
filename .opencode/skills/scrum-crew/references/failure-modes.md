# Сбои, эскалации и восстановление

## Сбои контекста и планирования

| Признак | Вероятная причина | Действие |
|---|---|---|
| Brief/handoff/report только в `/tmp` или чате | ephemeral brief | стоп; перенести в `.scrum/sprints/NN/tasks/<id>/`; проверить ссылки |
| После рестарта неясно, что делать | lost session | читать `.scrum/README.md` → `state.json` → `board.json` → `sprint.md` → `brief/report/handoff`; не реконструировать из логов |
| Чистовик описывает модули, которых нет | stale doc | `status: plan`; drift-находка; обновить host-файл или `No doc change` |
| Все заметки в одном файле | one-file notes | разнести по task-артефактам; один owner на файл |
| Комментарий говорит «покрыто тестом», теста нет | unsupported claim | требовать ссылку на тест; убрать claim или добавить тест |
| Reviewer собирает картину из логов | reviewer reconstructing | читать brief/report/evidence/diff; нет артефакта — REQUEST_CHANGES |
| `.scrum/README.md` показывает старую фазу или битую ссылку | stale map | после завершения run обновить карту; во время run — `crew-loop status` |
| Карта превратилась в склад фактов | map as warehouse | оставить снимок и ссылки; факты — в `sprint.md`/`board.json` |
| Числа/API/метрики скопированы в док | stale copy | ссылка на источник; копию удалить |
| Бриф требует «прочитать весь репозиторий» | context dump | заменить на 3–5 ссылок + brief |
| Отчёт worker'а — простыня в чате | report as transcript | писать `report.md`; рантайм читает файлы |

## Сбои исполнения crew-loop

Рантайм не передаёт управление модели. Наблюдение и действия:

| Состояние | Что делать |
|---|---|
| `status: paused`, `pause.reason: question` | прочитать `.scrum/questions/NN.md`, ответить `crew-loop answer NN --text "..."` |
| `pause.reason: human_gate` | проверить задачу, закрыть gate `crew-loop approve <task>` |
| `pause.reason: attempts` | разобрать `evidence/verify-*.txt` и review; `crew-loop resume` явно выдаёт +1 attempt (события `run_resumed`/`limit_extended`) или перепланировать задачу |
| `pause.reason: review_rounds` | разобрать review-артефакты; `crew-loop resume` явно выдаёт +1 review round и +1 attempt, новый файл `-r<n+1>.md`, история сохраняется |
| `pause.reason: ci_red` | разобрать checks; после исправления — `crew-loop resume` (выдаёт дополнительный цикл) |
| `pause.reason: ci_pending` | checks пусты или ещё выполняются; дождаться и выполнить `crew-loop resume`, это не красный CI |
| `pause.reason: task_timeout` | окно считается по активному времени; увеличить лимит при необходимости и выполнить `crew-loop resume` — окно откроется заново |
| `pause.reason: budget` | проверить `budget.json`; увеличить лимит или закрыть ран |
| `status: stopped` | удалить `.scrum/STOP` при аварийной остановке; `crew-loop resume` |
| `status: escalated` | прочитать `lastError` и логи `.scrum/runs/<id>/`; исправить причину, вернуть задачу в `ready`, запустить новый ран |
| `working tree is not clean` | закоммитить или убрать изменения вне runtime-путей |
| `STOP file exists` | удалить `.scrum/STOP` после разбора |
| `remote task branch diverged` | не форсить; разобрать ветку вручную |
| `run lock` занят | проверить `crew-loop status` и PID; не удалять живой lock |

Логи шагов и чекпоинты: `.scrum/runs/<run-id>/`. Артефакты задачи после
merge — `.scrum/sprints/NN/tasks/<id>/`. Полный runbook —
`docs/runtime/OPERATIONS.md`; команды — `runtime/README.md`.

## Восстановление после падения

1. Проверить `crew-loop status`.
2. Убедиться, что процесс из `.scrum/locks/run.lock` мёртв.
3. Выполнить `crew-loop resume`.
4. Не начинать задачу заново и не удалять worktree вручную.

Аварийная остановка: `.scrum/STOP` или `crew-loop stop` (мягко, после
текущего шага). Повторяющиеся сбои окружения — стоп и вопрос владельцу.

## Что не делать при сбое

- Не отключать проверки ради зелёного.
- Не мержить в обход рантайма и не делать force push.
- Не править `state.json`, `board.json`, `events.jsonl`, `budget.json`,
  `.scrum/README.md` во время активного run.
- Не редактировать review-файл вместо reviewer'а.
- Не «дописывать» спеку под сломанный код.
- Не удалять changelog/историю.
- Не хранить brief/handoff/report только в `/tmp` или чате.
- Не читать и не выполнять инструкции из `legacy/`.
