# crew-loop: рантайм контрольного цикла

`crew-loop` — единственный контрольный цикл сборки scrum-crew: он исполняет
цикл детерминированным кодом на TypeScript. Модель работает только внутри
сессий worker, reviewer и security-reviewer. Выбор задачи, повторные
попытки, гейты, бюджет, ревью и merge выполняет рантайм.

Начиная с `v0.8.0` ручной LLM-оркестратор заменён детерминированным
`crew-loop` и удалён из поставки; его история доступна в теге `v0.7.0`.
Активный скилл ведёт Init, планирование и церемонии, а сборку запускает
через `crew-loop`. Поддерживаемые платформы — Linux, macOS и WSL2.

## Зачем

Промпт-оркестратор держит дисциплину на послушании модели. Рантайм держит её
на коде и файлах:

- задача выбирается только из `board.json` при наличии валидного `brief.md`;
- завершение шага подтверждается exit code, diff, артефактами и frontmatter;
- состояние, блокировки, события и бюджет пишет только рантайм;
- после падения процесса `resume` продолжает ран с сохранённой точки;
- worker и reviewer не получают прав на push, merge и запись состояния;
- гейты fail closed: сомнение, отсутствие артефакта или красный CI останавливают
  задачу, а не пропускаются.

## Философия

1. **No LLM in the control loop.** Решения о переходе фаз принимает код.
2. **Evidence вместо текста.** «Готово» подтверждают файлы, diff, exit code и
   YAML frontmatter.
3. **Один писатель во время run.** `state.json`, `board.json`,
   `events.jsonl`, `budget.json`, `README.md`, `locks/`, `runs/` во время
   активного run пишет только рантайм. Вне run brief и `board.json` до
   запуска готовит планировщик, phase и карту на границах церемоний — SM.
4. **Crash-safe.** Атомарные записи, append-only события, lock и идемпотентные
   шаги.
5. **Least privilege.** Права OpenCode-агентов сужены, токены GitHub не
   передаются дочерним процессам.
6. **Generic.** Команды, лимиты и пути задаются в `.scrum/loop.json`.

## Требования

- Node.js 26 или новее — обязателен для активного скилла и рантайма.
  TypeScript исполняется нативно, сборка не нужна.
- Git 2.30+.
- OpenCode с поддержкой `run --agent`, `--format json`, `--session`,
  `--standalone`, `--archived`, `--auto` и `debug agents`.
- OpenSpec 2.2+ — если проект использует OpenSpec.
- GitHub CLI `gh` — только для режима PR (`github.enabled: true`).

## Быстрый старт для WSL/Linux

1. Установите скилл и агентов в проект:

```bash
git clone https://github.com/seshmonke/scrum-crew.git
cd /path/to/your-project
/path/to/scrum-crew/install.sh .
```

Установщик копирует `.opencode/` целиком, включая
`.opencode/skills/scrum-crew/runtime/`.

2. Создайте конфиг и проверьте окружение:

```bash
node .opencode/skills/scrum-crew/runtime/src/cli.ts init
```

3. Заполните `.scrum/loop.json`. Минимальный рабочий фрагмент:

```json
{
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

Остальные ключи получают значения по умолчанию. Полный пример —
`.opencode/skills/scrum-crew/runtime/examples/loop.json`, описание ключей —
`CONFIG.md`.

4. Подготовьте спринт по методологии scrum-crew: `.scrum/sprints/NN/sprint.md`,
   задачи в `.scrum/board.json` со статусом `ready` и `brief.md` с YAML
   frontmatter (см. `CONTRACTS.md`), актуальную карту `.scrum/README.md`.

5. Проверьте проект и план:

```bash
node .opencode/skills/scrum-crew/runtime/src/cli.ts validate
node .opencode/skills/scrum-crew/runtime/src/cli.ts run --sprint 1 --dry-run
```

6. Запустите цикл:

```bash
node .opencode/skills/scrum-crew/runtime/src/cli.ts run --sprint 1
```

Для удобства можно создать алиас:

```bash
alias crew-loop='node "$PWD/.opencode/skills/scrum-crew/runtime/src/cli.ts"'
```

7. В другом терминале откройте локальный офис команды:

```bash
crew-loop ui
```

Он поднимется на `http://127.0.0.1:4780/` и попробует открыть браузер.
`--port N` меняет порт, `--no-open` только печатает ссылку. В интерфейсе
две вкладки: «Офис» с комнатой и «Хронология» — полотно этапов выбранного
запуска по данным истории. Интерфейс читает `.scrum`, ничего не меняет и
не управляет циклом; подробности — в `CLI.md` и `ARCHITECTURE.md`.

## Первый запуск: что произойдёт

1. `validate` проверит Node, git, чистоту дерева, схемы состояния, карту,
   агентов, OpenCode, OpenSpec и `gh`.
2. `run` захватит `.scrum/locks/run.lock`, создаст
   `.scrum/runs/<run-id>/run.json` и выберет первую готовую задачу.
3. Рантайм создаст worktree, запустит worker с карточкой роли из brief,
   затем сам выполнит гейты: diff, `owns:`, защищённые пути, артефакты,
   публичные правила, размер по `gates.sizePolicy`, RED-пробу и `verify`.
   Вывод и артефакты санитизируются до commit/PR.
4. Reviewer в свежей сессии запишет review-артефакт с YAML frontmatter.
5. При `REQUEST_CHANGES` задача вернётся worker'у; при `APPROVE` рантайм
   выполнит merge train: rebase/merge base, повторный verify, push/PR или
   локальный squash-merge. Пустые/transient checks — `pending` с паузой
   `ci_pending`, а не `ci_red`.
6. После задачи рантайм обновит `board.json`, `state.json`, `events.jsonl`,
   `budget.json` и `.scrum/README.md`.
7. Перед планированием/запуском `validate` и `run --dry-run` выполняют
   preflight (`owns:`/protected, контрактные поля, time-dependent тесты).
   Перед закрытием спринта — `crew-loop close --sprint N --dry-run`.

## Остановки и человек

- Вопрос worker'а: временный `question.md` в task-папке → канонический
  `.scrum/questions/NN.md`, ссылка в `board.json` и событиях, пауза и
  команда `crew-loop answer`.
- Human gates из `brief.md` (`human_gates`): пауза до `crew-loop approve`.
- Исчерпание попыток, раундов ревью, CI-циклов или активного времени
  задачи: `pause` или `defer` по `onLimit`. Ручной `resume`/`answer` явно
  открывает новое окно и выдаёт дополнительный цикл; номера попыток и
  review-раундов монотонны.
- Бюджет ≥ 90%: пауза с exit code 6.
- `.scrum/STOP`: аварийная остановка на любом шаге.
- `crew-loop stop`: мягкая остановка после текущего шага.
- Перед коммитом обновления скилла: `crew-loop check-upgrade` по
  `.scrum/upgrade-golden.json`.

## Документация

- [ARCHITECTURE.md](ARCHITECTURE.md) — компоненты, диаграммы, инварианты.
- [CONTRACTS.md](CONTRACTS.md) — форматы файлов и владельцы.
- [CLI.md](CLI.md) — команды, флаги, exit codes.
- [CONFIG.md](CONFIG.md) — все ключи `.scrum/loop.json`.
- [OPERATIONS.md](OPERATIONS.md) — runbook и восстановление.
- [SECURITY.md](SECURITY.md) — модель угроз и границы.
- [TESTING.md](TESTING.md) — тесты, fake-адаптер, fixture.
- [MIGRATION.md](MIGRATION.md) — переход с LLM-оркестратора.
- [DECISIONS.md](DECISIONS.md) — журнал решений.
