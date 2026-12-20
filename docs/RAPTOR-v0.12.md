# Raptor-рефакторинг v0.12

Кампания Raptor 1-2-3 для линии `v0.11.0 → v0.12.0`: вопрос требований →
удаление → упрощение/интеграция → ускорение/автоматизация → замер.

## Миссия и границы

**Миссия:** переиспользуемая методология Scrum-команды агентов для
веб-разработки и детерминированный рантайм `crew-loop` с гейтами вместо
доверия к тексту модели.

**Главные сценарии:** установить скилл в проект; провести Init и
планирование; провести спринт через `crew-loop` до merge; закрыть спринт и
наблюдать состояние в локальном UI.

**Нельзя ломать:** роли, цикл Scrum, OpenSpec-поток, гейты DoR/DoD,
безопасность, автономность, отсутствие runtime-зависимостей и нативный
TypeScript под Node 26.

**Решения владельца:** официально поддерживаются Linux, macOS и WSL2;
нативный Windows выходит из обещаний; `gates.sizePolicy.include` по
умолчанию `["**"]` с exclude-списком; кампания выполняется полностью.

## База «до» (v0.11.0, `486b7d8`)

| Метрика | Значение |
|---|---:|
| Тестов проходило | 139 |
| Typecheck | зелёный |
| Coverage | 91,63% строк только по 5 файлам; `loop.ts` и UI исключены |
| Исходники runtime | 25 файлов / 9 874 строки |
| Тесты runtime | 26 файлов / 4 942 строки |
| UI | 6 файлов / 4 814 строк |
| `loop.ts` | 1 641 строка |
| `roles.md` | 772 строки одним файлом |
| Skill payload без `node_modules` | 139 файлов / 1 145 522 байта |
| Установленный payload | 93 файла / 752 571 байт после allowlist установщика |
| `legacy/0.7.0` | 35 файлов / 231 017 байт копировались в каждый проект |
| `check-public.mjs` | exit 1: 29 замечаний, включая абсолютные пути |
| Lockfile / CI | lockfile нет; `npm install --no-package-lock`; actions на тегах; только Ubuntu |

## Поколение 1 — требования и удаление

**Цель:** закрыть P1-риски, убрать мёртвое и устаревшее, не меняя основные
сценарии.

Сделано:

- **P1 env:** `sanitizedEnv()` в `process.ts` применяется к OpenCode,
  verify, RED-пробе, setup и OpenSpec; GitHub/SSH-переменные не наследуются.
- **P1 пути и ID:** allowlist для task/run id, containment-проверки путей
  brief/task/review/approval/worktree, валидация `run.json` и запрет
  `worktreeDir: "."`, `.git`, `.scrum` и выхода из репозитория.
- **Удаление:** `legacy/0.7.0`, `install.cmd`, `install.ps1`,
  Windows-only ветки, мёртвые `reviewToMarkdown`, `preflightReadyTasks`,
  `ensureRunDir`, недостижимая WIP-ветка и дубли `if/else`.
- **Установщик:** allowlist активных файлов скилла и агентов; без
  `runtime/test`, `runtime/examples`, `runtime/node_modules`, `legacy`.
- **Документация:** старые DESIGN/COMMUNICATION/DECISIONS/OPENSPEC помечены
  superseded; удалены противоречия о 12 слотах, WIP и exit 8; исправлена
  ссылка `motifs.md`; `docs/superpowers/**` очищены от локальных путей;
  `PROGRESS.md` в основном checkout не тронут.
- `configHash` теперь используется при resume: изменение конфига пишет
  событие `config_changed`.

**Замер:** тесты 139 → 158, `check-public` exit 1 → 0, legacy и
Windows-установщики удалены, payload сокращён до 93 файлов / 752 571 байта,
противоречий в активных доках нет.

## Поколение 2 — упрощение и интеграция

**Цель:** убрать разрозненные обходы и сделать неверные состояния
невозможными.

Сделано:

- **Идемпотентный merge:** `run.json.merge` фиксирует намерение/результат;
  PR ищется во всех состояниях; merge и локальный squash распознаются после
  падения; crash-injection тесты на PR create, GitHub merge и локальный
  squash.
- **Гейты после ревью:** повторная проверка ownership/protectedPaths/size
  на итоговом дереве, отклонение посторонних изменений worktree после
  APPROVE, hash `brief.md` в worktree и защита от подмены.
- **Close-валидатор:** проверяются `state.sprint`, review
  `task`/`round`/`reviewer`, passing verify evidence (`result: PASS`,
  `exit: 0`, `head`); SKILL и cycle разделяют автоматические и ручные гейты.
- **Универсальная конфигурация:** `sizePolicy` по умолчанию `["**"]` +
  excludes (включая `**/*.md`); политика без совпадений блокирует
  `validate`; `gates.preflight.schemaPaths` и `backlogPath` настраиваются.
- **STOP и лимиты:** ожидание GitHub checks прерывается STOP/stop.request;
  красный CI автоматически выдаёт ограниченный attempt/review round и не
  упирается в `maxAttempts`.
- **Права и git:** `scrum-orchestrator` получил least-privilege allowlist;
  `validate` проверяет его эффективные правила, включая allow-all; служебные
  git-вызовы используют `core.fsmonitor=false`,
  `safe.bareRepository=explicit`, `--no-ext-diff --no-textconv`.
- **Структура:** `loop.ts` (1 837 строк после добавлений) разделён на
  `loop-context/support/prompts/review/merge` и `loop.ts` — все файлы
  ≤ 490 строк; `roles.md` (772) стал индексом (101 строка), 21 карточка
  вынесена в `references/roles/<slug>.md` и загружается по slug.

**Ruling:** `ui-history.ts` (~1 404 строки) не разделён в этой генерации —
`createHistoryReader` держит общий кэш, anchor/mtime и построение таймлайна
в одном замыкании; вынос создаёт риск регрессии при уже покрытом поведении.
Стоимость: файл остаётся крупным долгом до следующей генерации.

**Замер:** тесты 158 → 176; `loop.ts` 1 641 → 6 файлов ≤ 490 строк;
карточка роли читается из одного файла; P1/P2-регрессии покрыты тестами.

## Поколение 3 — ускорение и автоматизация

**Цель:** закрепить инварианты автоматикой и ускорить цикл разработки.

Сделано:

- **CI:** `package-lock.json` + `npm ci`; actions прибиты к полным SHA;
  `persist-credentials: false`, `contents: read`; матрица Ubuntu + macOS;
  `check-public`, install smoke и docs-contract в CI.
- **Coverage:** весь `src/**/*.ts`, пороги 87/72/89 (строки/ветви/функции);
  `loop.ts` больше не скрыт.
- **События и логи:** `appendEvent` не читает весь `events.jsonl` (O(1),
  stat + последний байт; атомарный ремонт только при необходимости);
  10 000 добавлений: 4 662 мс → 147 мс. Логи шагов ограничены 16 МБ с
  маркером `[log truncated]`.
- **Бюджет:** проверки до и после агентного шага, `0` запрещает траты,
  sprint-лимиты из `budget.json`, заполнение `budget.json.by_role` и
  `run.json.usage.byRole`.
- **Установщик:** строгий разбор аргументов, проверка Node.js 26+,
  staging, backup `.opencode/backup-*`, `INSTALL_MANIFEST`, очистка
  устаревших файлов из manifest с сохранением пользовательских файлов.
- **UI:** контраст текста/элементов приведён к WCAG AA, минимальный шрифт
  12px, вкладки поддерживают Home/End, добавлен автоматический
  contrast-тест без новых runtime-зависимостей.
- **Релиз:** CLI `--version` читает `VERSION` скилла (`0.12.0`), обновлены
  README/CHANGELOG/MIGRATION, этот отчёт.

**Ruling:** ротация `events.jsonl` не добавлена — архив событий читают
`close`, `validate` и UI-история; вынос старых событий без согласованного
чтения рискует потерей trace. Сделаны O(1) append, атомарный ремонт хвоста и
лимит логов. Стоимость: `events.jsonl` ограничен только диском.

**Замер:** тесты 176 → 187, после финального fix-pass — 195; coverage
87,09 / 72,06 / 89,76 по всему `src/`; 10k событий 147 мс; install smoke
зелёный; UI a11y-тесты зелёные.

## Финальное ревью и fix-pass

Свежий ревьюер прошёл всю ветку и нашёл 1 Critical, 3 Important и 5 Minor.
Исправлены с RED→GREEN тестами:

- **Critical:** после `checks_failed` старый `merge` intent больше не
  переиспользуется — следующий цикл пушит исправленный head и передаёт его
  в `--match-head-commit`.
- **Important:** `/api/brief` валидирует id через `isSafeId` и не роняет
  сервер; probe-вызовы `validate`/`init` получают очищенное окружение;
  установщик удаляет известные legacy/test/examples/node_modules из дерева
  v0.11 без manifest (с backup).
- **Minor:** preflight не читает путь вне репозитория и пропускается при
  невалидном конфиге; исправлен EOF-пробел в `preflight.ts`; обновлён
  исторический раздел MIGRATION; тест финального size gate усилен и
  проверяет срабатывание на merge-verify; установщик поддерживает `--`.

## Итог «до / после»

| Метрика | v0.11.0 | v0.12.0 |
|---|---:|---:|
| Тестов | 139 | 195 |
| Исходники runtime | 25 файлов / 9 874 строки | 30 файлов / 10 729 строк |
| Тесты runtime | 26 файлов / 4 942 строки | 37 файлов / 6 344 строки |
| `loop.ts` | 1 641 строка | 490 строк + 5 модулей ≤ 452 строк |
| `roles.md` | 772 строки | 101 строка + 21 карточка |
| Coverage | 91,63% строк по 5 файлам | 87,09 / 72,06 / 89,76 по всем `src/` |
| Skill payload без `node_modules` | 139 файлов / 1 145 522 байта | 142 файла / 1 015 545 байт |
| Установленный payload | копировались test/examples/legacy | 93 файла / 752 571 байт |
| 10k событий | 4 662 мс | 147 мс |
| `check-public` | exit 1 (29 замечаний) | exit 0 |
| CI | 5 файлов coverage, Ubuntu, теги, `npm install` | весь `src/`, Ubuntu+macOS, SHA, `npm ci` |
| Платформы | Windows обещан, не проверен | Linux / macOS / WSL2 |

## Что не трогали и что осталось

- `ui-history.ts` — разделение отложено (см. ruling Поколения 2).
- Ротация `events.jsonl` — отложена до согласованного чтения архива всеми
  читателями (см. ruling Поколения 3).
- Живые прогоны с реальным OpenCode, `gh`/GitHub API, macOS CI и ручная
  браузерная проверка Canvas/UI в этой сессии не выполнялись; для них есть
  fake-тесты, контрактные тесты и добавленная матрица CI.
- `PROGRESS.md` в основном checkout не изменялся.

## Проверка

- `npm run typecheck` — exit 0.
- `node --test test/` — 195 тестов, 0 fail.
- `npm run test:coverage` — exit 0, 87,09 / 72,06 / 89,76.
- `node .opencode/skills/scrum-crew/scripts/check-public.mjs` — exit 0.
- `install.test.ts` — установка, scaffold, строгие флаги, backup/manifest,
  проверка Node 26 — зелёные.
- `docs-contract.test.ts` — ссылки, версии, отсутствие legacy/Windows
  обещаний — зелёные.
- `git diff --check` — exit 0.

## Следующая генерация

1. Разделить `ui-history.ts` на кэш/парсер/построитель таймлайна с
   регрессионными тестами.
2. Добавить ротацию `events.jsonl` с единым читателем архива для close,
   validate и UI-истории.
3. Прогнать живой e2e на OpenCode + GitHub в отдельном репозитории и
   зафиксировать метрики токенов/времени; проверить macOS job в CI.
