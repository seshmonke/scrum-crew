# Переход с LLM-оркестратора на crew-loop

Переход поэтапный. Ручной режим scrum-crew остаётся рабочим: рантайм
включается только при наличии `.scrum/loop.json` и запуске `crew-loop`.

## Что остаётся в `SKILL.md`

- Режимы Init, Sprint, Upgrade, Audit, Single task.
- Роли, церемонии, шаблоны, OpenSpec, merge train, аудит.
- Правила контекста, durable task workspace, свежести и trace.
- Короткая отсылка: если в проекте есть `.scrum/loop.json`, контрольный цикл
  исполняет `crew-loop`; вручную параллельно его не ведут.

Ни одна инструкция ролей и гейтов не удаляется. Рантайм реализует ту же
методологию кодом.

## Что меняется в привычках

1. **Запуск.** Вместо промпта «запусти спринт» контрольный цикл запускается
   командой `crew-loop run --sprint N`.
2. **Brief.** В начало `brief.md` добавляется YAML frontmatter с `task`,
   `sprint`, `slug`, `tier`, `change`, `owns`, `human_gates`. Без него задача
   не выбирается рантаймом.
3. **Доска.** Задачи должны иметь статус `ready`, `sprint` и путь `brief`.
   Рантайм сам меняет статусы во время рана.
4. **Планирование остаётся за LLM/PO.** Рантайм не придумывает продукт,
   спринт, brief'ы, change и оценки. Он исполняет уже подготовленный план.
5. **Вопросы.** Worker пишет `question.md` в папке задачи; человек отвечает
   `crew-loop answer`. Вопросы не задаются в чат.
6. **Human gates.** Концепт, прод, секреты, безопасность, внешние гейты
   перечисляются в `human_gates`; человек закрывает их `crew-loop approve`.
7. **Ревью.** Reviewer пишет `verdict` и `blocking` в YAML frontmatter.
   `REQUEST_CHANGES` без `blocking` невалиден. PR создаётся после ревью,
   поэтому `pr: null` — штатное значение; связь с PR хранится в board/state.
8. **Merge.** Push, label, checks, squash-merge и снятие worktree выполняет
   рантайм. Агенты не пушат и не мержат.
9. **Пауза и продолжение.** После вопроса, gate, лимита или падения —
   `crew-loop status`, затем `answer`/`approve`/`resume`.
10. **Стоп.** Мягко — `crew-loop stop`, аварийно — `.scrum/STOP`.

## Установка обновления

Обновление ставится тем же установщиком, что и первичная установка, без
`--with-scaffold`: он обновляет `.opencode/skills/scrum-crew/` и
`.opencode/agents/scrum-*.md`, включая `runtime/`. Файлы `.scrum/`,
`openspec/`, `docs/` и код проекта не перезаписываются.

Ubuntu / macOS / WSL:

```bash
git -C /path/to/scrum-crew fetch --tags
git -C /path/to/scrum-crew checkout v0.7.0
cd /path/to/your-project
/path/to/scrum-crew/install.sh .
```

Windows PowerShell:

```powershell
git -C C:\path\to\scrum-crew fetch --tags
git -C C:\path\to\scrum-crew checkout v0.7.0
cd C:\path\to\your-project
C:\path\to\scrum-crew\install.cmd -Target .
```

Проверьте установку:

```bash
cat .opencode/skills/scrum-crew/VERSION
node .opencode/skills/scrum-crew/runtime/src/cli.ts --help
```

Версия должна быть `0.7.0`. Удалите устаревшую папку
`.opencode/skills/sprint-crew/`, если она осталась. Откат — переключить
клонированный репозиторий scrum-crew на предыдущий тег и повторно запустить
установщик без `--with-scaffold`.

## Порядок миграции

1. Обновите скилл установщиком (`install.sh` / `install.ps1` / `install.cmd`)
   по командам выше. Установщик копирует runtime вместе со скиллом.
2. Убедитесь, что агенты `scrum-worker`, `scrum-reviewer`,
   `scrum-security-reviewer` имеют `mode: all` и permissions из поставки.
3. Выполните `crew-loop init` — появится `.scrum/loop.json`. Заполните
   `commands.verify`, `commands.verifyT0` (если нужен), `commands.redProbe`,
   `agent.opencode.*`, `git.*`, `github.*`.
4. Добавьте YAML frontmatter в brief'ы задач, которые будут исполняться
   рантаймом. Проверьте `owns:` и `tier`.
5. Приведите `board.json`: нужные задачи `ready`, зависимости заполнены.
6. Проверьте `.scrum/README.md` и `state.json`; `crew-loop validate` должен
   пройти без ошибок.
7. Сделайте `crew-loop run --sprint N --dry-run`.
8. Запустите одну T0/T1-задачу без human gates:
   `crew-loop run --sprint N --task ID`.
9. После успеха расширяйте использование на остальные задачи.

## Совместимость состояния

- `state.json` и `board.json` остаются `schema: 1`; новые поля рантайма
  необязательны для старых инструментов.
- `events.jsonl` сохраняет старые события и дописывает новые с полями
  `run`, `actor`, `data`.
- `budget.json` сохраняет старые ключи и добавляет `by_task`, `run`,
  `usage_missing`.
- Ревью-артефакты и task-артефакты лежат по путям методологии.

## Откат

1. Остановите активный ран: `crew-loop stop`, при необходимости
   `.scrum/STOP`.
2. Убедитесь, что нет живого процесса и lock можно игнорировать; удалите
   `.scrum/locks/run.lock`, если процесс мёртв.
3. Удалите или переименуйте `.scrum/loop.json` — ручной режим снова
   включается по умолчанию.
4. При необходимости удалите `.worktrees/` после проверки, что в них нет
   незакоммиченных изменений.
5. История `.scrum/runs/`, `.scrum/reviews/`, `questions/`, `approvals/`
   остаётся аудит-следом; её можно архивировать.
6. Для полного отката верните предыдущую версию скилла и агентов через
   установщик или revert PR.

Рантайм не меняет `openspec/specs/` и не переписывает историю main, поэтому
откат не требует миграции кода или спек.
