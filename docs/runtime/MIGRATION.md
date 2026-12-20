# Миграции crew-loop

## v0.12.0 → v0.13.0

- **Новые ключи конфига необязательны.** Старые `.scrum/loop.json` валидны:
  `review.rereviewScope` получает `"delta"`, `fullRereviewThresholdLines` —
  `600`. Для прежнего полного повторного ревью задайте
  `"review": { "rereviewScope": "full" }`.
- **Review frontmatter.** Новые ревью обязаны содержать `head` — полный
  40-символьный SHA проверенного HEAD. Старые review-файлы без `head` не
  ломают `crew-loop close`: он печатает предупреждение, если события для
  этого ревью тоже без `head`. Новый рантайм такое ревью не принимает для
  merge — при необходимости перезапустите ревью на текущем head.
- **Usage.** `run.json` получил необязательный `usage.sessions`. Старые
  `run.json` читаются; возобновление старой сессии без базы использует
  stream-fallback без двойного счёта, а при его отсутствии — `usageMissing`.
  После обновления расход возобновляемых сессий перестаёт удваиваться.
- **События.** `review_started`/`review_verdict` расширены полями `head`,
  `scope`, `previousHead`, `deltaLines`, `severity`, `durationMs`, `usage`,
  `role`, `model`; добавлено событие `review_invalidated`. Старые события
  читаются `ui`, `close` и `metrics`; неизвестные новые поля не ломают
  прежних читателей.
- **Метрики.** Добавлена команда `crew-loop metrics --sprint N [--json]`.
- **Промпты и роли.** Обновлены карточки reviewer/security, шаблон review и
  `references/git-quality.md`: severity-дисциплина, tier-aware чек-лист,
  delta-инструкции, лимит двух ролей и рекомендация 400–600 строк. Правила
  проектов (включая Local Hand) в инструмент не переносятся.
- `VERSION` — `0.13.0`; установка стандартная, без `--with-scaffold`.

## v0.11.0 → v0.12.0

- **Платформы:** официально поддерживаются Linux, macOS и WSL2; нативный
  Windows не поддерживается, Windows-установщики удалены.
- **Установочный payload:** архив ручного режима, `runtime/test`,
  `runtime/examples` и `runtime/node_modules` больше не копируются, а при
  обновлении существующего проекта удаляются из установленной копии
  (предварительно сохраняются в `.opencode/backup-*`).
- **Размер PR:** `gates.sizePolicy.include` по умолчанию `["**"]`,
  `exclude` дополнен `**/*.md`. Политика, не матчащая ни одного файла
  репозитория, теперь блокирует `validate`.
- **Preflight:** пути схем и backlog настраиваются через
  `gates.preflight.schemaPaths` (дефолт `["src",
  "packages/shared/src", "apps/api/src"]`) и
  `gates.preflight.backlogPath` (дефолт `docs/tasks/backlog.md`).

## v0.10.0 → v0.11.0

Изменения `v0.11.0` обратно совместимы для данных проекта; установка —
стандартным `install.sh` без `--with-scaffold` между спринтами.
Поддерживаемые платформы — Linux, macOS и WSL2; нативный Windows не
поддерживается.

1. **Проектные кастомизации.** Если `.opencode/agents/*` или файлы
   `.opencode/skills/scrum-crew/**` правились под проект, до установки
   сохраните backup и golden-файл `.scrum/upgrade-golden.json`. После
   установки сравните весь `.opencode` с backup, верните проектные блоки
   (T2-гейты, лимит размера PR, runtime-патчи) и выполните
   `crew-loop check-upgrade`; красная проверка блокирует коммит обновления.
   Процедура — `references/upgrade.md` §5–5.1.
2. **Размер PR.** В `.scrum/loop.json` ключ `gates.sizeExemptPaths` заменён
   на `gates.sizePolicy: { include, exclude }`. Старый ключ принимается при
   загрузке и превращается в `sizePolicy.exclude` с дефолтным include;
   обновите конфиг явно, чтобы политика была видна в проекте. `openspec/**`,
   `docs/**`, `.scrum/**`, generated drizzle snapshots и lockfiles в лимит
   не входят.
3. **Brief.** Все `ready`-задачи (включая уже запланированные до
   обновления) обязаны иметь `role` (slug из `references/roles.md`);
   `skills` необязателен. Done/deferred/архивные задачи без `role` не ломают
   `validate`; `board.owner` новой задачи — шляпа роли, агент остаётся
   `scrum-worker`. Перед первым `crew-loop validate` после обновления
   добавьте `role` в brief'ы готовых задач.
4. **Вопросы.** Канонический артефакт — `.scrum/questions/NN.md`; worker
   пишет временный `question.md` только как сигнал. Рантайм удаляет его,
   сохраняет ссылку в `board.json` (`question`) и событии `question_asked`.
5. **Pause/resume.** `maxTaskMinutes` считает активное время; ручной
   `resume`/`answer` открывает новое окно и явно выдаёт дополнительный цикл
   (`run_resumed`, `limit_extended`). Старые `run.json` без
   `taskActiveMs`/`extensions` читаются с нулевыми значениями. Новые причины
   паузы: `ci_pending`; красный CI — только `ci_red`.
6. **Новые команды.** `crew-loop close --sprint N --dry-run` (валидатор
   закрытия и канонический trace), `crew-loop check-upgrade` (golden-блоки),
   read-only `GET /api/brief` для planning без run.
7. **Проектные проверки.** `scripts/check-public.mjs` скилла и модуль
   `runtime/src/public-rules.ts` можно использовать в проектном
   `check:public` и CI; runtime-тесты и typecheck добавлены в
   `.github/workflows/ci.yml` репозитория скилла. Проектные workflow, backlog
   и локальные golden-ожидания обновляются на стороне проекта.

## Переход на crew-loop и v0.8.0

> **Исторический раздел.** Ниже описана процедура тех лет; для перехода на
> v0.12 используйте раздел `v0.11.0 → v0.12.0` и текущий `install.sh`
> (manifest, backup, удаление архива/test/examples). Команды `git checkout
> v0.8.0` и ручное удаление архивных файлов приведены только как история.

Начиная с `v0.8.0` `crew-loop` — единственный контрольный цикл сборки.
Ручной LLM-оркестратор переведён в архив и не поддерживается. Init,
планирование, церемонии, аудит и обновление скилла остаются за активным
скиллом.

## Что остаётся в активном `SKILL.md`

- Режимы Init, Sprint planning, Ceremonies, Upgrade, Audit, Single task.
- Роли, планирование, OpenSpec, обзор, ретро, закрытие, аудит.
- Правила контекста, brief frontmatter, durable-артефактов и свежести.
- Запуск сборки через `crew-loop` и обработка пауз/эскалаций.

Ручной диспатч, worktree, merge train, ретраи, бюджет, STOP и
восстановление после падения в активном скилле отсутствуют.

## Где лежит архив

Архив инструкций ручного режима до `v0.8.0` удалён из репозитория и
установочного payload в v0.12. Точная история доступна в git-теге `v0.7.0`;
активный скилл на неё не ссылается.

## Установка обновления

Обновление ставится тем же установщиком, что и первичная установка, без
`--with-scaffold`: он обновляет `.opencode/skills/scrum-crew/` и
`.opencode/agents/scrum-*.md`. Файлы `.scrum/`, `openspec/`, `docs/` и код
проекта не перезаписываются.

Linux / macOS / WSL2:

```bash
git -C /path/to/scrum-crew fetch --tags
git -C /path/to/scrum-crew checkout v0.8.0
cd /path/to/your-project
/path/to/scrum-crew/install.sh .
```

Проверьте установку:

```bash
cat .opencode/skills/scrum-crew/VERSION
node .opencode/skills/scrum-crew/runtime/src/cli.ts --help
```

Версия должна быть `0.8.0`.

### Удаление устаревших активных файлов

Установщик копирует файлы поверх и не удаляет старые. После обновления
удалите из активного скилла файлы, перенесённые в архив:

```bash
rm -f \
  .opencode/skills/scrum-crew/references/orchestrator.md \
  .opencode/skills/scrum-crew/assets/pr.md \
  .opencode/skills/scrum-crew/assets/task.md
rm -rf .opencode/skills/sprint-crew   # если осталась старая папка
```

Файлы `references/cycle.md`, `references/context.md`,
`references/git-quality.md`, `references/failure-modes.md`,
`assets/review.md`, `assets/brief.md`, `assets/context.md` и
`assets/sprint.md` перезаписаны новыми версиями; удалять их не нужно.

## Что меняется в проекте

1. Запуск сборки — только `crew-loop run --sprint N`. Ручной диспатч и
   merge не используются.
2. Brief задач должен иметь YAML frontmatter (`task`, `sprint`, `slug`,
   `tier`, `change`, `owns`, `human_gates`).
3. Задачи в `board.json` получают `status: "ready"`, `sprint`, `brief`,
   `depends_on`.
4. Review-артефакты задач: `.scrum/reviews/NN-<task>-r<n>.md`; для T2 —
   `NN-<task>-security-r<n>.md` со строгим YAML frontmatter.
5. Обзор спринта — `.scrum/sprints/NN/review.md` по `assets/review.md`;
   task review — `assets/review-task.md`.
6. Trace в `sprint.md` синхронизирует SM на обзоре и закрытии из
   `board.json`, событий и review-артефактов.
7. Вопросы — `crew-loop answer`; human gates — `crew-loop approve`.
8. Вне активного run SM обновляет phase/карту на границах церемоний;
   во время run это делает только рантайм.

## Порядок миграции

1. Обновите скилл установщиком по командам выше и удалите устаревшие
   активные файлы.
2. Убедитесь, что агенты `scrum-worker`, `scrum-reviewer`,
   `scrum-security-reviewer` имеют `mode: all` и permissions из поставки,
   а `scrum-orchestrator` обновлён до планирования/церемоний.
3. Выполните `crew-loop init`, если `.scrum/loop.json` ещё нет. Заполните
   `commands.verify`, `commands.verifyT0` (если нужен),
   `commands.redProbe`, `agent.opencode.*`, `git.*`, `github.*`.
4. Добавьте YAML frontmatter в brief'ы задач, которые будут исполняться
   рантаймом. Проверьте `owns:`, `tier`, `human_gates`.
5. Приведите `board.json`: нужные задачи `ready`, зависимости заполнены.
6. Проверьте `.scrum/README.md` и `state.json`; `crew-loop validate` должен
   пройти без ошибок.
7. Сделайте `crew-loop run --sprint N --dry-run`.
8. Запустите одну T0/T1-задачу без human gates:
   `crew-loop run --sprint N --task ID`.
9. После успеха расширяйте использование на остальные задачи.

## Совместимость состояния

- `state.json` и `board.json` остаются `schema: 1`; поля рантайма
  необязательны для старых инструментов.
- `events.jsonl` сохраняет старые события и дописывает новые с полями
  `run`, `actor`, `data`.
- `budget.json` сохраняет старые ключи и добавляет `by_task`, `run`,
  `usage_missing`.
- Task-артефакты и review лежат по путям методологии.

## Откат

- **Быстрый откат кода и инструкций:** остановите активный ран
  (`crew-loop stop` или `.scrum/STOP`), переключите клон scrum-crew на
  тег `v0.7.0` и повторно запустите установщик без `--with-scaffold`.
  Удалите новые активные файлы, которых не было в `v0.7.0`, если они
  мешают: `assets/review-task.md`.
- **Данные проекта:** `.scrum/state.json`, `board.json`, `events.jsonl`
  совместимы; задачи, выполненные рантаймом, остаются в истории.
- **Ручной режим:** не поддерживается. История инструкций `0.7.0` доступна
  в git-теге `v0.7.0`.

Рантайм не меняет `openspec/specs/` и не переписывает историю main, поэтому
откат не требует миграции кода или спек.
