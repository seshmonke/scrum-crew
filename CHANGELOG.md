# Changelog

## v0.13.0 — 2026-12-20

### Added

- **Exact-head trace:** review frontmatter получил `head` (полный 40-символьный
  SHA), рантайм валидирует его на момент ревью, пишет в `review_started` /
  `review_verdict` и сверяет primary/security review. Перед merge diff задачи
  без runtime-артефактов сравнивается с отревьюенным до и после sync базы и
  после merge-verify; rebase с тем же diff допустим, изменение содержимого
  блокирует merge (`review_invalidated`, возврат в `FIXING`). `close` читает
  legacy-ревью без `head` с предупреждением и проверяет `head` против
  verify-evidence и событий.
- **Scoped re-review:** раунд 1 — full; раунд ≥ 2 по умолчанию delta с прошлыми
  находками, `previousHead`, списком файлов и статистикой. Конфиг
  `review.rereviewScope: "delta" | "full"` и
  `review.fullRereviewThresholdLines` (дефолт 600); fallback на full при
  отсутствии/невалидности/legacy прошлого артефакта. Security-reviewer работает
  в delta по своим находкам.
- **Телеметрия ревью:** события содержат `scope`, `head`, `previousHead`,
  `deltaLines`, `role`, `model`, `severity` P0–P3, `durationMs` и usage
  конкретного ревью. Команда `crew-loop metrics --sprint N [--json]` считает
  число ревью, долю `REQUEST_CHANGES`, P0–P3, время, токены/стоимость и долю
  стоимости ревью по задачам и ролям; старые события читаются как неполные.
- **Высокосигнальные промпты и роли:** обновлены `reviewPrompt`, карточки
  reviewer/security-reviewer, `assets/review-task.md`, роли и `git-quality.md`:
  проверка claims против evidence, tier-aware чек-лист, severity-дисциплина,
  delta-инструкции, лимит двух взглядов и рекомендация 400–600 строк для T2.
- **Fake-адаптер:** плейсхолдер `{{head}}` для review-сценариев.

### Fixed

- **Двойной учёт usage возобновляемых сессий:** экспорт возвращает накопленный
  итог всей сессии; теперь в `run.json.usage.sessions` хранится база по
  `sessionId`, и вызов добавляет только прирост. При недоступном export —
  stream-fallback; старая сессия без базы не вычитает накопленный экспорт
  вслепую. Это исправляет завышение `budget.json`, `byRole` и `byTask`.

### Changed

- `VERSION` — `0.13.0`; обновлены `CONTRACTS.md`, `CONFIG.md`,
  `ARCHITECTURE.md`, `TESTING.md`, `MIGRATION.md`, `DECISIONS.md`, `CLI.md`,
  `SECURITY.md`, README и пример `runtime/examples/loop.json`. Старые
  `.scrum/loop.json`, review-файлы и события обратно совместимы.

## v0.12.0 — 2026-12-20

### Added

- **Идемпотентный merge:** `run.json.merge` фиксирует намерение и результат
  PR/merge; PR ищется во всех состояниях, локальный и GitHub merge
  распознаются после падения, повторный merge не создаёт дублей.
- **Целостность после ревью:** `brief.md` хэшируется при переносе в
  worktree, посторонние изменения worktree после APPROVE отклоняются,
  ownership/protectedPaths/sizePolicy перепроверяются на итоговом дереве.
- **Закрытие спринта:** `close` проверяет `state.sprint`, review
  `task`/`round`/`reviewer`, passing verify evidence (`result: PASS`,
  `exit: 0`, `head`); SKILL и cycle разделяют автоматические и ручные гейты.
- **Универсальная конфигурация:** `gates.sizePolicy.include` по умолчанию
  `["**"]` с exclude-списком (включая `**/*.md`); политика без совпадений
  блокирует `validate`; пути preflight-схем и backlog настраиваются через
  `gates.preflight.schemaPaths`/`backlogPath`.
- **STOP во время checks и отдельные CI-циклы:** ожидание GitHub checks
  прерывается `STOP`/`stop.request`; красный CI автоматически выдаёт
  ограниченный attempt/review round по `maxCiRedCycles`.
- **Производительность и бюджет:** `events.jsonl` дописывается O(1) с
  атомарным редким ремонтом хвоста; логи шагов ограничены 16 МБ; бюджет
  проверяется до и после агентного шага, `0` запрещает траты, поддержаны
  sprint-лимиты и `budget.json.by_role`.
- **Безопасность:** все дочерние процессы (verify, RED, setup, OpenSpec)
  получают очищенное окружение; task/run id и пути валидируются; `run.json`
  проверяется схемой; `scrum-orchestrator` ограничен least-privilege
  permissions; git-вызовы используют `core.fsmonitor=false`,
  `safe.bareRepository=explicit`, `--no-ext-diff --no-textconv`.
- **Установщик:** строгий разбор аргументов, проверка Node.js 26+, staging,
  backup `.opencode/backup-*`, manifest и очистка устаревших файлов;
  нативный Windows и `install.cmd`/`install.ps1` удалены из поставки.
- **CI и UI:** `package-lock.json` + `npm ci`, SHA-pinned actions,
  `persist-credentials: false`, матрица Ubuntu/macOS, coverage всего
  `src/` с порогами 87/72/89, `check-public`, install/docs smoke;
  контраст UI приведён к WCAG AA, минимальный шрифт 12px, вкладки
  поддерживают Home/End; CLI `--version` читает `VERSION` скилла.

### Changed

- **Структура:** `loop.ts` разделён на `loop-context/support/prompts/review/merge`
  (каждый файл ≤ ~500 строк); `roles.md` стал индексом, 21 карточка ролей
  вынесена в `references/roles/<slug>.md` и загружается по одной.
- **Платформы:** официально поддерживаются Linux, macOS и WSL2. Архив
  ручного режима удалён из репозитория и payload (история — в теге `v0.7.0`).
- **Документация:** старые DESIGN/COMMUNICATION/DECISIONS/OPENSPEC помечены
  superseded, дубли upgrade/migration сведены, `check-public` проходит на
  репозитории.

### Migration

- Установите `v0.12.0` через `install.sh` без `--with-scaffold`; установщик
  создаст backup и удалит устаревшие файлы из manifest.
- Нативный Windows не поддерживается — используйте WSL2.
- Если в проекте был свой `gates.sizePolicy`, проверьте include/exclude под
  новый дефолт `["**"]`; schematic-пути и backlog при необходимости задайте
  в `gates.preflight`. Данные `.scrum/` и `run.json` обратно совместимы:
  новые поля `merge`, `briefHash`, `usage.byRole` необязательны.

## v0.11.0 — 2026-12-20

### Added

- **Публичные правила и санитизация рантайма:** единый модуль
  `runtime/src/public-rules.ts` (private key, GitHub/AWS/Slack/Google/LLM
  ключи, JWT, database URL с паролем, абсолютные пути, телефоны, email,
  allowlist `example.com`/`example.org`/`users.noreply.github.com`) и
  skill-скрипт `scripts/check-public.mjs` для проектов. Рантайм санитизирует
  вывод verify/RED-пробы, report/handoff/question/evidence, review-артефакты,
  события и approvals; перед commit проверяет staged-файлы, а нарушение в
  worker-файлах переводит задачу в `FIXING` с понятной причиной.
- **Роль в brief и контракт вопроса:** `role` (slug карточки из
  `references/roles.md`, обязателен для новых `ready`-задач; старые
  done/архивные brief'ы совместимы) и `skills`; карточка роли печатается в
  prompt worker'а, шляпа пишется в `board.owner`. Канонический вопрос —
  `.scrum/questions/NN.md`; временный `question.md` в task-папке — только
  сигнал, ссылка сохраняется в `board.json` и событиях.
- **Preflight планирования:** `validate` и `run --dry-run` ловят пересечение
  `owns:` с `protectedPaths`, поля AC/delta-спеки без shared/API-схемы
  (если нет явного `Residual PBI: PBI-...` с owner/сроком в
  `docs/tasks/backlog.md`), потребителей shared-контракта вне `owns:` и
  жёсткие даты в time-dependent тестах.
- **Закрытие спринта:** `crew-loop close --sprint N --dry-run` проверяет
  done-задачи, соответствие `task_done` событиям board, durable-артефакты,
  живой residual PBI для `[ ]` в `tasks.md`, ссылки и trace-таблицу;
  печатает канонический trace без изменения файлов.
- **Офис без run:** UI показывает planning/READY из `state.json`/
  `board.json` (задачи по статусам, роли, ссылки на brief через read-only
  `/api/brief?sprint=N&task=<id>`, следующий шаг).
- **Golden-проверка upgrade:** `crew-loop check-upgrade` читает
  `.scrum/upgrade-golden.json` проекта и падает, если проектный блок
  (T2-гейты, лимит PR, runtime-патч) потерян; `references/upgrade.md`
  требует diff всего `.opencode` до/после и запуск проверки.
- **CI и тесты:** `.github/workflows/ci.yml` запускает runtime typecheck,
  тесты и coverage ядра; добавлены регрессионные тесты на все правила
  `check:public`, санитизацию, роль, размер PR, GitHub checks, pause/resume,
  preflight, close, planning UI и upgrade guard.

### Changed

- **Политика размера PR:** один манифест `gates.sizePolicy` include/exclude
  (`apps/**`, `packages/**`, `scripts/**`, `infra/**`,
  `apps/api/drizzle/*.sql`; исключены docs, `.scrum/**`, `openspec/**`,
  generated drizzle snapshots и lockfiles). Старый `gates.sizeExemptPaths`
  мигрируется при загрузке конфига; документация и contract-тест сверяют
  дефолт, `examples/loop.json` и `docs/runtime/CONFIG.md`.
- **GitHub checks:** пустой/transient/unparseable ответ и неизвестный bucket
  считаются `pending` с ограниченным retry; таймаут pending — пауза
  `ci_pending`, не `ci_red`. PR создаётся с меткой `reviewed`, метка
  добавляется до ожидания checks; добавлены тесты аргументов `gh`.
- **Pause/resume:** `maxTaskMinutes` считает активное время задачи (паузы и
  ожидание владельца не расходуют окно); ручной `resume`/`answer` открывает
  новое окно и явно выдаёт дополнительный цикл (`attempts`, `review_rounds`,
  `ci_red`) с событиями `run_resumed`/`limit_extended`. `attempt` и
  `reviewRound` монотонны, старые review-файлы не перезаписываются.

### Migration

- Установить `v0.11.0` установщиком без `--with-scaffold`; `.scrum/`,
  `openspec/`, `docs/` и код проекта не перезаписываются.
- В проекте с кастомизациями `.opencode`: сделать backup, после установки
  сравнить весь `.opencode` и восстановить проектные блоки; golden-файл
  `.scrum/upgrade-golden.json` и `crew-loop check-upgrade` — см.
  `references/upgrade.md` §5.1.
- Для новых `ready`-задач добавить `role` в brief (старые done/архивные
  brief'ы без `role` продолжают читаться).
- В `.scrum/loop.json` заменить `gates.sizeExemptPaths` на
  `gates.sizePolicy` (старый ключ поддерживается как миграция при загрузке).
- Проектные `scripts/check-public-repo.mjs` и CI-workflow могут
  импортировать/вызывать `.opencode/skills/scrum-crew/scripts/check-public.mjs`
  или `runtime/src/public-rules.ts`; подробности — `docs/runtime/MIGRATION.md`.

## v0.10.0 — 2026-12-19

### Added

- **Вкладка «Хронология» в `crew-loop ui`:** рядом с офисом появилось
  чёрно-белое полотно этапов выбранного запуска: ось времени, дорожки
  Запуск, Задача, Подготовка, Код, Проверки, Ревью, Безопасность, PR и CI,
  Вливание, Человек; роли, отрезки со статусами, кликабельные точки
  событий и карточка с временем, длительностью, сущностью и деталями.
  Доступны выбор запуска из истории, прокрутка, зум, «Вписать»,
  удержание правого края активного запуска, «К сейчас», живое обновление
  и баннер потери связи.
- **История запусков:** `ui-history.ts` читает `events.jsonl` и
  `runs/*/run.json` (плюс `state.json`, `board.json`, brief), кеширует
  последние 20 000 событий с дозаписью и перечитыванием при переписывании,
  отдаёт `GET /api/history` и `GET /api/history?run=<id>` только на
  `127.0.0.1`. Битые и отсутствующие файлы дают предупреждения, а не 500;
  пути, секреты и управляющие символы вычищаются.
- **Тесты и документация:** добавлены `ui-history.test.ts` и проверки
  `/api/history`, вкладок и статики; обновлены `docs/runtime/` и README
  (93 теста).

### Migration

- Breaking changes и миграция не требуются: установите `v0.10.0`
  установщиком без `--with-scaffold`; `.scrum/`, `openspec/` и код проекта
  не меняются.
- Откройте `crew-loop ui` и переключитесь на вкладку «Хронология» (нужен
  Node.js 26+).

## v0.9.0 — 2026-12-19

### Added

- **Локальный офис `crew-loop ui`:** команда запускает сервер только на
  `127.0.0.1` (порт 4780; флаги `--port N`, `--no-open`) и открывает
  страницу с пиксельной комнатой, ролями Worker, Reviewer, Security и
  Runtime, облачками последних действий, лентой событий и карточкой роли.
  Интерфейс только читает `.scrum`, не управляет циклом, не использует
  сеть, CDN и сборку. Есть пустое состояние, паузы, T2, потеря и
  восстановление связи, режим уменьшенной анимации.
- **Потоковые логи шагов:** `runProcess` пишет stdout/stderr на диск по мере
  поступления и усекает файлы при старте процесса. `activity.ts` разбирает
  `tool_use` OpenCode в короткие русские подписи и безопасные цели (без
  промптов, reasoning, вывода инструментов, абсолютных путей и секретов).
- **Снимок и сервер:** `ui-model.ts` собирает снимок из `state.json`,
  `board.json`, `run.json`, `events.jsonl`, brief и хвоста лога шага;
  `ui-server.ts` отдаёт `/api/snapshot` и фиксированную статику, проверяет
  `Host`, разрешает только GET, включает строгую CSP и `no-store`.
- **Документация и тесты:** обновлены `docs/runtime/` (`CLI`, `CONTRACTS`,
  `ARCHITECTURE`, `SECURITY`, `TESTING`, `README`, `DECISIONS`), `README.md`
  и `runtime/README.md`; добавлены тесты на потоковые логи, активность,
  снимок, сервер и сквозной fixture-прогон (80 тестов).

### Migration

- Breaking changes и миграция не требуются: установите `v0.9.0` установщиком
  без `--with-scaffold`; `.scrum/`, `openspec/` и код проекта не меняются.
- Для локального мониторинга выполните `crew-loop ui` (нужен Node.js 26+).

## v0.8.0 — 2026-12-18

### Breaking

- **Ручной LLM-оркестратор переведён в архив.** Активный скилл ведёт Init,
  планирование, обзор, ретро, закрытие, аудит и обновление; сборку задач
  исполняет только `crew-loop`. Ручной диспатч, worktree, merge train,
  ретраи, бюджет, STOP и восстановление в активных инструкциях удалены.
- **Сборка без `.scrum/loop.json` не стартует.** Init выполняет
  `crew-loop init`, настройку `.scrum/loop.json` и `crew-loop validate`.
- **Новые контракты артефактов:** `brief.md` требует YAML frontmatter,
  task-review — `.scrum/reviews/NN-<task>-r<n>.md` со строгим frontmatter
  (T2 — `-security-r<n>.md`), обзор спринта —
  `.scrum/sprints/NN/review.md`. Trace в `sprint.md` синхронизирует SM на
  обзоре/закрытии из `board.json`, событий и review-артефактов.

### Added

- **Архив `legacy/0.7.0/`:** полный снимок ручных инструкций (`SKILL-0.7.0.md`,
  references, assets, scripts, карточки агентов, `SCHEME-0.7.0.md`) с
  баннером `ARCHIVED` в каждом Markdown-файле и запретом читать архив для
  активного агента. Файл снимка не называется `SKILL.md`, чтобы архив не
  обнаруживался как отдельный навык.
- **Активный `SKILL.md` — короткий роутер:** таблица «ситуация → reference»,
  прямые ссылки, лимит < 500 строк, описание с триггерами.
- **Новые/обновлённые шаблоны:** `assets/review-task.md`, frontmatter в
  `assets/brief.md`, карта входа под формат `crew-loop` в
  `assets/context.md` и `template/.scrum/README.md`, trace-статусы и review
  пути в `assets/sprint.md`.
- **Обновлённые references:** `cycle.md`, `context.md`, `git-quality.md`,
  `failure-modes.md` переписаны без ручного управления циклом; `init.md`,
  `openspec.md`, `roles.md`, `communication.md`, `audit.md`, `upgrade.md`
  согласованы с рантаймом.
- **Агенты:** `scrum-orchestrator` ведёт планирование и церемонии;
  `scrum-worker` не делает commit/push/PR; `scrum-reviewer` и
  `scrum-security-reviewer` пишут review-файлы со строгим frontmatter.
- **Документация:** обновлены `docs/SCHEME.md`, `docs/DECISIONS.md` (D21),
  `docs/runtime/` (`README`, `ARCHITECTURE`, `CONTRACTS`, `MIGRATION`,
  `DECISIONS` R22–R24, `TESTING`), `README.md`.
- **Тест контракта документации:** `runtime/test/docs-contract.test.ts`
  проверяет frontmatter `SKILL.md`, лимит строк, относительные ссылки,
  отсутствие активных ссылок на архив и отсутствие `SKILL.md` в `legacy/`.

### Removed

- Из активного скилла удалены `references/orchestrator.md`, `assets/pr.md`,
  `assets/task.md`; они сохранены в `legacy/0.7.0/`.
- Из `SKILL.md` удалены ручной диспатч, WIP-очередь, merge train, recovery,
  autopilot и псевдокод оркестратора.

### Migration

- Обновить скилл установщиком без `--with-scaffold` до `v0.8.0`.
- Удалить устаревшие активные файлы:
  `references/orchestrator.md`, `assets/pr.md`, `assets/task.md` и старую
  папку `.opencode/skills/sprint-crew/`.
- Выполнить `crew-loop init` (если конфига нет), заполнить
  `.scrum/loop.json`, добавить YAML frontmatter в brief'ы, перевести задачи
  в `ready`, выполнить `crew-loop validate` и `run --dry-run`.
- Полная процедура — `docs/runtime/MIGRATION.md`; откат — переустановка
  тега `v0.7.0`.

## v0.7.0 — 2026-12-18

- **Рантайм `crew-loop`:** детерминированный контрольный цикл на TypeScript
  в `.opencode/skills/scrum-crew/runtime/`. Node 26+, нативное исполнение
  `.ts`, ноль runtime-зависимостей.
- **CLI:** `init`, `validate`, `run --dry-run`, `status`, `resume`, `stop`,
  `answer`, `approve`; exit codes 0–7.
- **Конфиг `.scrum/loop.json`:** команды гейтов, лимиты, бюджет, WIP,
  адаптер OpenCode, git/GitHub, OpenSpec, owns/защищённые пути/RED-проба.
- **Машина состояний:** READY → PREPARING → WORKING → VERIFYING →
  REVIEWING → MERGING → DONE; FIXING, BLOCKED, DEFERRED, PAUSED, ESCALATED.
- **Гейты кодом:** непустой diff, `owns:`, защищённые пути, артефакты,
  лимит размера PR, RED-проба во временном worktree, `verify`, строгий
  YAML frontmatter ревью, security-review для T2.
- **Merge train:** rebase/merge base, повторный verify, push, PR, метка
  `reviewed` только при APPROVE, ожидание checks, squash-merge, локальный
  режим без GitHub, без force push.
- **Durable и crash-safe:** атомарные записи, append-only `events.jsonl`,
  lock с PID, `resume`, чекпоинты артефактов, идемпотентные PR/merge.
- **Безопасность:** агенты в `mode: all`, permissions по принципу
  «последнее совпавшее», запрет `external_directory`, запись только review
  для ревьюеров, очистка GitHub-токенов у дочерних процессов, STOP на
  каждом шаге.
- **Вопросы и human gates:** `.scrum/questions/NN.md`, `question.md`,
  `.scrum/approvals/<task>.json`, автоматическое продолжение после
  `answer`/`approve`.
- **Документация:** 10 файлов в `docs/runtime/` — README, ARCHITECTURE,
  CONTRACTS, CLI, CONFIG, OPERATIONS, SECURITY, TESTING, MIGRATION,
  DECISIONS.
- **Тесты:** `node:test` без сети и реальных OpenCode/gh; 48 unit и
  интеграционных сценариев на fixture с fake-адаптером; покрытие ядра
  ≥ 80% строк; `tsc --noEmit`.
- **Скилл:** короткая отсылка к рантайму при наличии `.scrum/loop.json`;
  ручной режим и references не изменены. Установщики копируют runtime
  вместе с `.opencode/`.
- Migration: для включения рантайма выполнить `crew-loop init`, заполнить
  `.scrum/loop.json` и добавить YAML frontmatter в brief'ы. Ручной режим без
  `loop.json` продолжает работать без изменений. Подробно —
  `docs/runtime/MIGRATION.md`.

## v0.6.1 — 2026-11-28

- **Голос и мотив разделены:** голос — инвариант, центральный образ —
  переменная. Один образ на текст; не повторять в следующих трёх.
- **`docs/design/motifs.md`:** журнал образов и слов-подписей; шаблон —
  `template/docs/design/motifs.md`.
- **`scripts/motif-check.sh`:** проверка нового текста против корпуса:
  слова-подписи и повтор внутри текста.
- **Правило «не называй приём»:** пауза, тишина, воздух, ритм строятся
  структурой, а не словом.
- **Интеграция:** Copywriter DoD, init, review, README, SCHEME, DECISIONS
  (D20).
- **Evidence:** `docs/evidence/COPYWRITER-ROLE.md` — MOTIF/GREEN-проверка
  на корпусе текстов.
- Migration: не требуется; новые файлы ставятся установщиком.

## v0.6.0 — 2026-11-28

- **Роль Copywriter:** 15-я постоянная карточка — голос, сообщения и
  тексты всех поверхностей. Граница с Growth/Content: каналы и метрика —
  Growth, слова — Copywriter.
- **`references/copywriting.md`:** кодекс вкуса, шкала голоса, лексикон,
  анти-слоп, процесс, инструменты, тренировка, чек-лист, источники.
- **`scripts/slop-check.sh`:** проверка готового текста на штампы,
  канцелярит и давление; входит в DoD роли.
- **Интеграция:** `SKILL.md`, `init.md`, `cycle.md`, `communication.md`,
  `README.md`, `assets/review.md`, `assets/daily.md`, `docs/DECISIONS.md`
  (D19); `docs/design/content.md` — зона Copywriter.
- **Evidence:** `docs/evidence/COPYWRITER-ROLE.md` — RED/GREEN-проверка
  роли на двух брифах.
- Migration: не требуется; новые файлы ставятся установщиком.

## v0.5.1 — 2026-11-28

- **Raptor-поколение 1 → 2:** полный проход по скиллу — требования →
  удаление → упрощение → ускорение → автоматизация.
- Сокращены дубли: `SKILL.md` 343 → 271 строка; `scrum.md` 86 → 65;
  `context.md` 178 → 138; `openspec.md` 216 → 197; `orchestrator.md`
  258 → 245. Всего скилл 3645 → 3455 строк, 17698 → 16512 слов.
- У каждого факта снова один host-файл: карта — `assets/context.md`,
  brief — `assets/brief.md`, trace — `assets/sprint.md`, drift —
  `assets/review.md`, статусы — `references/context.md`.
- Добавлена схема работы скилла — `docs/SCHEME.md`; отчёт Raptor —
  `docs/RAPTOR-v0.5.md`.
- Поведение, роли, цикл, гейты, OpenSpec и merge train не менялись.
- Migration: не требуется; пути и статусы v0.5.0 сохранены.

## v0.5.0 — 2026-11-28

- **Context/navigation layer:** `.scrum/README.md` — карта входа (phase,
  sprint, goal, next gate, active tasks; 5–6 ссылок; вопрос → файл; что не
  читать). Пишет только SM/оркестратор на границах фаз; устаревшая фаза
  или битая ссылка — провал гейта.
- **Durable task workspace:** `.scrum/sprints/NN/tasks/<id>/` с `brief.md`,
  `report.md`, `handoff.md`, `evidence/`. `/tmp`, чат и worktree больше не
  источник истины.
- **Brief как контекстный пакет:** objective, AC, owns, контракты,
  non-goals, output format, tools/sources, evidence, stop conditions +
  обязательный read-back.
- **Subagent output to files:** worker пишет report/evidence, координатору
  возвращает резюме + ссылку; reviewer читает brief/report/evidence/PR/diff,
  не логи.
- **Freshness protocol:** `status: plan | active | done | superseded`,
  `updated`, `owner`, `sprint`, `task`, `change`, `links`; PR задачи —
  правка host-файла или `No doc change: <причина>`; drift-проверка в ревью.
- **Conflict-aware WIP:** 1–2 задачи; WIP 6 — потолок; общие файлы и
  контракты — последовательно; конфликт — сигнал планировщику, не
  rebase-лотерея.
- **Trace и события:** trace-таблица `task → change → PR → review →
  evidence → status`; события несут `task`, `pr`, `commit`, `artifact`;
  review-артефакты — task id + PR.
- **Audit metrics:** discovery/activation, task success, efficiency,
  errors/recovery, durable %, trace %, map freshness, drift, stale claims,
  rework из-за контекста; оценка по конечному состоянию и чекпоинтам.
- **New files:** `references/context.md`, `assets/context.md`,
  `assets/brief.md`, `assets/report.md`; `assets/task.md` — deprecated stub.
- **Dry-run:** `.scrum/sprints/99/` показывает путь нового агента;
  установщик его не копирует.

### Migration v0.4.0 → v0.5.0

1. Обновить скилл установщиком без `--with-scaffold`.
2. Создать `.scrum/README.md` из `assets/context.md`; заполнить phase/
   sprint/goal/gate/active tasks и ссылки. Существующий файл — слить, не
   перезаписывать.
3. Для активных задач создать `.scrum/sprints/NN/tasks/<id>/` и перенести
   brief/handoff/report/evidence из `/tmp` или worktree. Worktree удалён —
   восстановить из `sprint.md`, PR и диффа с пометкой источника.
4. `assets/task.md` больше не шаблон: новые брифы — `brief.md`;
   `report.json` — `report.md`.
5. Старые `docs/tasks/NN-*.md` не перемещать без решения владельца; новый
   файл спринта — `.scrum/sprints/NN/sprint.md`, `INDEX.md` ссылается на
   него.
6. Добавить контекстные шапки новым/изменяемым докам; архивы массово не
   переписывать.
7. Миграция — отдельным PR между спринтами; продукт и код не менять.

## v0.4.0 — 2026-11-27

- **Breaking:** скилл и репозиторий переименованы в `scrum-crew` /
  «Scrum Crew»; skill-id `sprint-crew`, папка
  `.opencode/skills/sprint-crew/` и старый URL больше не используются.
  Миграция — README/D16; команда «через sprint-crew» остаётся
  legacy-триггером на один релиз.
- Tier + TDD/ATDD: Tier PBI, RED-evidence, ATDD test plan, T2-артефакты.
- T2-глубина: владельцы практик, threat model/contract/SLO,
  evidence-check в merge train.
- Quality waves, debt budget, postmortems и метрики внедрения.
- Инструкция обновления существующих проектов: `references/upgrade.md`,
  `VERSION`, режим Upgrade; только между спринтами, отдельным PR, через
  установщик без `--with-scaffold`.
- `docs/evidence/SKILL-METHODOLOGY.md`: gap-аудит и проверки.

## v0.3.0 — 2026-11-26

- Добавлены on-demand шляпы: Growth / Content, Support / Community,
  Legal / Privacy.
- Только карточки ролей: без новых агентов, бэклогов и репозиториев.
- Активация под конкретный PBI; нет дейли; задачи через PO.
- Legal имеет вето на релиз при нарушении закона/приватности.
- Raptor generation 3: +89 строк, 0 новых файлов.

## v0.2.1 — 2026-11-26

- Fix: аудитор может писать только отчёт в `docs/quality/audits/`,
  остальное — read-only.
- Уточнено: read-only к коду/скиллу/спекам, единственная запись — отчёт.

## v0.2 — 2026-11-26

- Добавлена мета-роль **Methodology Auditor** (on-demand, read-only).
- Аудит запускается только при наличии материалов: pilot / full,
  иначе `No audit: insufficient material`.
- 1–3 находки с доказательством, root cause, owner и метрикой.
- Отчёты — `docs/quality/audits/`; изменения через ADR/PR.
- Kill criteria: нет эффекта два аудита — роль удаляется.
- Raptor generation 2: +2 файла, +145 строк, SKILL 135 → 150.

## v0.1 — 2026-11-26

- Первый публичный скилл Scrum-команды агентов.
- Стадия Init: продукт → стек → delivery → walking skeleton.
- Спринт 4–8 часов, 4–6 циклов, дейлик на границе цикла.
- 14 карточек ролей, 12 слотов в коде, circuit breaker.
- OpenSpec: change на PBI, delta specs, verify, archive.
- Шина сообщений: три уровня, sync/focus, протоколы.
- Merge train для личного приватного репозитория.
- Raptor-рефакторинг: 21 → 17 файлов, 1406 → 1272 строк.
- Установщики: `install.cmd`, `install.ps1`, `install.sh`.
