# Runbook: эксплуатация crew-loop

## Подготовка проекта

1. Установите скилл: `/path/to/scrum-crew/install.sh .` Устанавливаются
   агенты, скилл и `.opencode/skills/scrum-crew/runtime/`.
2. Выполните `crew-loop init`.
3. Заполните `.scrum/loop.json`: как минимум `commands.verify`; для T1/T2 —
   `commands.redProbe`; для PR-режима — `github.enabled: true`,
   `github.binary`, `git.remote`.
4. Проверьте brief'ы: у каждой задачи `ready` должен быть YAML frontmatter
   (`task`, `sprint`, `slug`, `tier`, `change`, `owns`, `human_gates`).
5. Убедитесь, что `.scrum/README.md` актуален: phase/sprint/active tasks
   совпадают с `state.json`/`board.json`.
6. Запустите `crew-loop validate`.

## Первый безопасный запуск

```bash
crew-loop validate
crew-loop run --sprint 3 --dry-run
crew-loop run --sprint 3 --task 03.2
```

`--dry-run` не меняет файлы. Для первой задачи выбирайте T0 или небольшую T1
с явным `owns:` и без human gates.

## Наблюдение

```bash
crew-loop status
crew-loop status --json
tail -n 20 .scrum/events.jsonl
jq '.' .scrum/runs/<run-id>/run.json
```

Логи шагов лежат в `.scrum/runs/<run-id>/<task-id>/`:
`worker-1.stdout.jsonl`, `worker-1.stderr.log`, `reviewer-1.*`,
`verify-1.txt`, `setup-0.*`. Чекпоинты артефактов —
`.scrum/runs/<run-id>/checkpoints/<task-id>/`.

## Паузы и ответы

Статус `paused` всегда содержит причину в `run.json.pause.reason`.

### Вопрос worker'а

1. `crew-loop status` покажет `pause: question (question 01)`.
2. Прочитайте `.scrum/questions/01.md`.
3. Ответьте:

```bash
crew-loop answer 01 --text "Использовать 42"
```

Команда дописывает ответ в файл вопроса и автоматически продолжает ран. При
повторе worker получает тот же `attempt` и ту же сессию, а ответ добавляется в
prompt. Новый вопрос снова ставит ран на паузу.

### Human gate

1. Причина `human_gate`, gates перечислены в `run.json.pause.gates`.
2. Проверьте задачу и примите решение.
3. Подтвердите:

```bash
crew-loop approve 03.2 --reason "согласовано"
```

Файл `.scrum/approvals/03.2.json` закрывает все gates задачи. Ран
продолжается автоматически.

### Лимит попыток, раундов ревью, CI или времени

Причина `attempts`, `review_rounds`, `ci_red`, `ci_pending` или `task_timeout`.

- Лимит времени считается по активному времени задачи: паузы и ожидание
  владельца не расходуют окно. Ручной `resume`/`answer` открывает новое окно
  `maxTaskMinutes` и явно выдаёт дополнительный цикл: `attempts` → +1 attempt,
  `review_rounds` → +1 review round и +1 attempt, `ci_red` → +1 CI cycle,
  attempt и review round. Причина и выдача пишутся в события `run_resumed` и
  `limit_extended`.
- Номера `attempt` и `reviewRound` монотонны: новый раунд ревью — новый файл
  `NN-<task>-r<n>.md`, старые вердикты не перезаписываются.
- `ci_pending` — checks не зарегистрировались или ещё идут; это не красный CI,
  `maxCiRedCycles` не расходуется. После `resume` ожидание повторяется.
- Можно также увеличить лимит в `.scrum/loop.json` перед `resume` или
  разобрать артефакты и перепланировать задачу.
- При `onLimit: "defer"` задача уже переведена в `deferred`, а ран завершён.

### Бюджет

Причина `budget`, exit code 6. Usage достиг
`pauseAtBudgetRatio` от лимита задачи или рана. Увеличьте лимит в
`loop.json` и выполните `resume` либо завершите ран вручную. При
`usage_missing: true` проверьте, что OpenCode возвращает usage; без него
лимиты не применяются.

## Остановка

### Мягкая

```bash
crew-loop stop --reason "нужно проверить результат"
```

Ран завершит текущий шаг и остановится со статусом `stopped`, exit code 5.
Файл запроса: `.scrum/runs/<run-id>/stop.request`; после обработки удаляется.

### Аварийная

```bash
touch .scrum/STOP
```

Проверяется перед каждым шагом, во время процессов и во время ожидания
GitHub checks. Процесс worker, verify или RED-пробы получает сигнал и
убивается вместе с группой процессов. Ран получает статус `stopped` и
причину `STOP file`. Для продолжения удалите `.scrum/STOP` и выполните
`crew-loop resume`.

## Падение процесса и восстановление

1. Проверьте `crew-loop status`. Статус может остаться `running`, если процесс
   убили без записи финального состояния.
2. Убедитесь, что PID из `.scrum/locks/run.lock` мёртв.
3. Выполните:

```bash
crew-loop resume
```

`resume`:

- снимает lock, если PID на этом хосте мёртв;
- не даёт продолжить ран при живом другом процессе (exit 7);
- повторяет незавершённый шаг;
- не увеличивает `attempt`, если worker упал до завершения шага;
- переиспользует worker/reviewer сессию из `run.json`;
- перепроверяет внешние эффекты: существующий PR, ветку, merge.

Если worktree потерян, `resume` завершится ошибкой; артефакты остаются в
`.scrum/runs/<run-id>/checkpoints/`, но автоматическая реконструкция кода не
выполняется. Разберите ран вручную и создайте новую задачу.

## Красный CI

Пустой/transient ответ `gh pr checks` или ещё не зарегистрированные checks
считаются `pending` и опрашиваются до `github.checkTimeoutMinutes`. Если
checks так и не появились, ран останавливается с причиной `ci_pending` (это
не `ci_red` и не расходует `maxCiRedCycles`); после `crew-loop resume` проверка
повторяется. Только реальный fail/cancel считается красным CI: первый красный
цикл возвращает задачу в `FIXING`, автоматически выдаёт отдельные attempt и
review round (событие `limit_extended`, причина `ci_red`), worker получает
текст ошибки checks; после исправления требуются новый verify и новый раунд
ревью. Поэтому исчерпанный `maxAttempts` не блокирует CI-исправление раньше
`maxCiRedCycles`. После `maxCiRedCycles` ран останавливается с причиной
`ci_red`.

## Зависший или устаревший lock

Lock содержит `runId`, `pid`, `hostname`. Автоматически снимается только lock
мёртвого PID на текущем хосте. Lock с другого хоста или с живым PID не
трогайте вручную, пока не убедитесь, что процесс действительно не работает.

## Worktree и ветки

- Worktree: `<worktreeDir>/<task-id>-<slug>`.
- Ветка: `<branchPrefix><task-id>-<slug>`.
- После `done`, `deferred` и `merge` worktree и локальная ветка удаляются.
- При паузе worktree сохраняется для `resume`.
- Если процесс упал и worktree остался, `resume` переподключит его. Не
  создавайте второй worktree на ту же ветку.

## Локальный режим и PR-режим

**local** (`github.enabled: false`): в основном рабочем каталоге должна быть
активна ветка main. После verify рантайм делает `git merge --squash` и коммитит
только изменения задачи. Runtime-файлы состояния остаются незакоммиченными и
не входят в коммит.

**PR** (`github.enabled: true`): рантайм пушит ветку, создаёт или обновляет
PR, добавляет метку `reviewed`, ждёт checks, делает
`gh pr merge --squash --match-head-commit <sha>`, затем `git fetch` и
`git merge --ff-only origin/<base>` в основном каталоге. Метка должна
существовать в репозитории; `validate` проверяет это заранее.

## Типичные ошибки

| Сообщение / причина | Что делать |
|---|---|
| `commands.verify must be configured` | заполнить `commands.verify` |
| `base ref not found: origin/main` | выполнить `git fetch` или проверить remote/baseBranch |
| `working tree is not clean` | закоммитить/убрать изменения вне runtime-путей |
| `README.md: phase ... != state ...` | обновить карту или запустить ран, который перегенерирует её; для ручного ремонта исправить снимок |
| `opencode agent has mode subagent` | перевести агента в `mode: all` или `primary` |
| `agent ... must resolve to deny` | обновить permissions агента по документации `SECURITY.md` |
| `another crew-loop process is active` | дождаться процесса или проверить lock; не удалять живой lock |
| `run ... waits for answer to question` | `crew-loop answer <id> --text ...` |
| `STOP file exists` | удалить `.scrum/STOP`, затем `resume` |
| `review artifact missing` | проверить лог reviewer и permissions на `.scrum/reviews/*` |
| `RED probe passed but must fail` | тест не воспроизводит дефект на базовом коммите; переписать тест/задачу |
| `GitHub label not found` | создать метку в репозитории или изменить `github.reviewedLabel` |
| `remote task branch diverged; force push is forbidden` | не форсить; разобрать ветку вручную и перезапустить задачу |

## Ручной разбор после эскалации

Статус `escalated` терминален: `active_run` очищен, задача переведена в
`blocked`. Исправьте причину (конфиг, права, brief, окружение), переведите
задачу в `ready` в `board.json` и запустите новый `crew-loop run`.
