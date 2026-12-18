# CLI: команды и exit codes

Запуск без сборки:

```bash
node .opencode/skills/scrum-crew/runtime/src/cli.ts <command> [flags]
```

Переменная `CREW_LOOP_ROOT` задаёт рабочий каталог; по умолчанию берётся
текущий каталог. Для git-команд корнем считается `git rev-parse
--show-toplevel`.

## Exit codes

| Код | Значение |
|---:|---|
| 0 | Успех: команда выполнена, ран завершён, validate прошёл |
| 1 | Операционная ошибка: повреждённый файл, git/IO/неожиданное исключение |
| 2 | Ошибка аргументов CLI |
| 3 | Preflight/validate не пройден |
| 4 | Ран на паузе, эскалирован или ждёт человека (вопрос, gate, лимит) |
| 5 | Ран остановлен: `.scrum/STOP` или `crew-loop stop` |
| 6 | Достигнут порог бюджета |
| 7 | Lock рана удерживает другой живой процесс |

## `init`

```bash
crew-loop init [--force]
```

- Создаёт `.scrum/loop.json` с дефолтами, если файла нет.
- `--force` перезаписывает только `loop.json`; `state.json`, `board.json`,
  `events.jsonl`, `budget.json` создаются только при отсутствии и никогда не
  перезаписываются.
- Добавляет runtime-пути в `.git/info/exclude`, если это git-репозиторий.
- Проверяет окружение и печатает доступность `node`, `git`, `opencode`,
  `openspec`, `gh`. Отсутствие необязательных инструментов не ошибка.
- Дефолтный `commands.verify` равен `null`: его нужно заполнить перед
  `validate`.

## `validate`

```bash
crew-loop validate
```

Проверяет:

- Node.js ≥ 26;
- git-репозиторий и чистое рабочее дерево (runtime-пути игнорируются);
- схему `state.json`, `board.json`, `budget.json`, `events.jsonl`;
- свежесть `.scrum/README.md` и живые ссылки;
- наличие sprint-файла активного спринта;
- наличие `.opencode/skills/scrum-crew/SKILL.md` и файлов агентов;
- `commands.verify` и корректность остальных ключей `loop.json`;
- наличие remote и `remote/<baseBranch>`, если remote задан;
- для адаптера `opencode`: `opencode --version`, нужные флаги
  `opencode run --help`, `opencode debug agents`, режим агентов
  `primary/all`, ключевые deny/allow правила permissions;
- для OpenSpec: версия ≥ 2.2, если OpenSpec включён или существует каталог
  `openspec/`;
- для GitHub-режима: `gh auth status` и наличие метки `reviewed`;
- отсутствие `.scrum/STOP`.

Exit 0 при успехе, 3 при ошибках.

## `run`

```bash
crew-loop run --sprint N [--task ID] [--max-tasks K] [--dry-run]
```

- `--sprint N` обязателен. Требуется
  `.scrum/sprints/NN/sprint.md`.
- `--task ID` выбирает только указанную задачу; она должна быть `ready`.
- `--max-tasks K` завершает ран после K обработанных задач (`done` или
  `deferred`).
- `--dry-run` печатает план и не меняет файлы, не создаёт worktree, не
  делает fetch и не берёт lock. Кандидаты — задачи `ready` нужного спринта
  с выполненными зависимостями и валидным `brief.md`.

Перед запуском выполняется `validate`. При `state.phase: INIT` запуск
отклоняется: сначала закройте Init. При наличии активного рана команда
завершается ошибкой: используйте `resume` или `stop`. При успешном
прохождении всех доступных задач exit 0; пауза — 4; бюджет — 6; STOP — 5;
lock — 7.

## `status`

```bash
crew-loop status [--json]
```

Показывает фазу, спринт, активный ран, lock, задачу, фазу задачи, попытку,
раунд ревью, причину паузы, usage и статусы задач доски. `--json` печатает
`{ state, active_run, runs, tasks }`.

## `resume`

```bash
crew-loop resume [run-id]
```

Продолжает ран из сохранённой точки. Без аргумента берёт `state.active_run`
или последний ран. Отказывается продолжать:

- завершённый, проваленный или эскалированный ран;
- ран с существующим `.scrum/STOP`;
- ран, ожидающий ответ на вопрос (сначала `answer`);
- ран, если активен другой run-id.

Повторяет незавершённый шаг, не увеличивая номер попытки worker при повторе
после падения процесса. Мёртвый lock снимается автоматически; живой lock
даёт exit 7.

## `stop`

```bash
crew-loop stop [--reason TEXT]
```

Мягкая остановка: пишет `.scrum/runs/<run-id>/stop.request`. Активный ран
завершает текущий шаг и останавливается со статусом `stopped` и exit 5.
Если ран не активен, команда сообщает об этом и возвращает 0.

Для немедленной остановки создайте файл `.scrum/STOP` вручную. Рантайм
проверяет его перед каждым шагом и во время выполнения процессов, убивает
группу процессов и пишет событие `stop_requested`/`run_stopped`.

## `answer`

```bash
crew-loop answer <question-id> --text TEXT
```

Записывает ответ в `.scrum/questions/<question-id>.md`, сохраняет
`pendingAnswer`, добавляет событие `question_answered` и автоматически
продолжает ран. Если ран не ждёт этот вопрос, возвращает 4.

## `approve`

```bash
crew-loop approve <task-id> [--reason TEXT]
```

Закрывает human gates задачи: пишет `.scrum/approvals/<task-id>.json` со
списком gates из `brief.md` и добавляет событие `human_gate_approved`. Если
активный ран ждёт этот gate, ран продолжается автоматически.

## Примеры

```bash
# проверить проект и посмотреть план
crew-loop validate
crew-loop run --sprint 3 --dry-run

# запустить одну задачу
crew-loop run --sprint 3 --task 03.2

# посмотреть состояние
crew-loop status --json

# ответить на вопрос 01 и продолжить
crew-loop answer 01 --text "Использовать 42"

# подтвердить human gate
crew-loop approve 03.2 --reason "согласовано владельцем"

# мягко остановить после текущего шага
crew-loop stop --reason "проверить результат"

# продолжить после падения или паузы
crew-loop resume
```
