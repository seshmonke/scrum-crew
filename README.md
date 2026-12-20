# Scrum Crew

Переиспользуемая методология Scrum-команды агентов для веб-разработки.
Одна команда, 15 ролей, спринт 4–8 часов, OpenSpec для поведения,
монорепозиторий, последовательный merge train.

Статус: **v0.11.0**. Продукт и стек не входят — они определяются на стадии
Init в каждом проекте. Сборку задач исполняет `crew-loop`; ручной
LLM-оркестратор архивный (`legacy/0.7.0`).

## Что даёт

- **Init как стадия 0:** продукт → стек → delivery → walking skeleton.
  Код не пишется, пока не определены Goal, пользователь, сценарий,
  метрика и non-goals.
- **Карта входа:** `.scrum/README.md` — phase, sprint, active tasks,
  active run и ссылки; до run её готовит планировщик, во время run
  обновляет `crew-loop`, после — SM. Субагент стартует с карты и brief
  задачи, а не с корня репозитория.
- **Durable task workspace:** `.scrum/sprints/NN/tasks/<id>/` с brief,
  report, handoff и evidence. Переживает рестарт машины; `/tmp` и чат —
  не хранилище.
- **Свежесть:** `status: plan|active|done|superseded`, `updated`, `owner`,
  `sprint`, `task`, `change`, `links`; PR задачи правит host-файл или
  пишет `No doc change`; ревью проверяет drift.
- **Спринт 4–8 часов:** 4–6 циклов по 60–90 минут, дейлик на границе
  цикла.
- **15 ролей:** PO, SM, Architect, Fullstack, Frontend, Backend, Data, QA,
  Tester, DevSecOps, White Hacker, Designer, Copywriter, User Proxy,
  Delivery.
- **Copywriter:** голос, сообщения и тексты всех поверхностей; журнал
  мотивов, гейт против слопа и `scripts/slop-check.sh`.
- **OpenSpec:** каждый behavior-changing PBI = change с proposal, delta
  specs, design и tasks; ревью намерения до кода.
- **Последовательная сборка:** `crew-loop` исполняет одну задачу за раз,
  contract baseline, file ownership и circuit breaker.
- **Связь:** структурированная шина + sync/focus, design council на
  развилках, continuous только для инцидентов.
- **Аудит методологии:** on-demand мета-роль, только при наличии
  материалов; 1–3 системные находки, read-only, изменения через ADR/PR.
- **On-demand шляпы:** Growth/Content, Support/Community, Legal/Privacy —
  только под PBI своего домена, без второго бэклога; Legal имеет вето.
  Copywriter — постоянная роль: голос нужен каждому PBI, где есть текст.
- **Безопасность:** автор ≠ ревьюер, least privilege, нет прод-доступа,
  гейты командами, а не мнениями.
- **Рантайм `crew-loop`:** единственный контрольный цикл сборки на
  TypeScript (Node 26+, без сборки и runtime-зависимостей): выбор задачи,
  ретраи, гейты, ревью, merge train, бюджет, `resume`, `STOP`. LLM работает
  только внутри сессий worker/reviewer; активный скилл ведёт Init,
  планирование и церемонии.

## Требования

- [OpenCode](https://opencode.ai/) — скиллы и субагенты.
- [OpenSpec](https://openspec.dev/) 2.2+ — `openspec` в PATH.
- Git.
- Node.js 26+ — обязателен для активного скилла и `crew-loop`.
- GitHub CLI `gh` — опционально, для PR и merge train.

## Установка

### Windows

```powershell
git clone https://github.com/seshmonke/scrum-crew.git
cd C:\path\to\your-project
C:\path\to\scrum-crew\install.cmd -Target .
```

С каркасом проекта (только в пустой проект, существующие файлы не
перезаписываются):

```powershell
C:\path\to\scrum-crew\install.cmd -Target . -WithScaffold
```

`install.cmd` обходит ExecutionPolicy только для этого запуска. Прямой
вызов `.ps1` — `powershell -ExecutionPolicy Bypass -File .\install.ps1`.

### Ubuntu / macOS / Linux

Ubuntu 22.04+ и macOS. Нужны `git`, `curl`, `bash`.

```bash
# 1. OpenSpec (standalone, без Node)
curl -fsSL https://openspec.dev/cli/install.sh | sh

# 2. Скилл
git clone https://github.com/seshmonke/scrum-crew.git
cd /path/to/your-project
chmod +x /path/to/scrum-crew/install.sh
/path/to/scrum-crew/install.sh . --with-scaffold
```

`install.sh` — bash-скрипт, работает на Ubuntu без PowerShell. Если
`openspec` не в PATH, добавьте строку, которую напечатает установщик
(обычно `export PATH="$HOME/.local/bin:$PATH"`), и откройте новый терминал.

### Вручную

Скопировать `.opencode/skills/scrum-crew/` и `.opencode/agents/scrum-*.md`
в `.opencode/` проекта.

### Миграция с `sprint-crew`

Репозиторий и скилл переименованы в `scrum-crew`. Старые ссылки на
GitHub редиректятся, но установленную копию нужно обновить вручную:

1. Переустановите скилл установщиком `install.sh` / `install.cmd` — он
   обновит и `.opencode/skills/scrum-crew/`, и
   `.opencode/agents/scrum-*.md` — или скопируйте и то и другое вручную.
2. Удалите старую папку `.opencode/skills/sprint-crew/`, иначе OpenCode
   увидит две версии скилла.
3. Команда «через sprint-crew» пока принимается как legacy; новая —
   «через scrum-crew».
4. Если в `opencode.json` есть правила для skill-id `sprint-crew`,
   замените их на `scrum-crew`.

Новая версия раскатывается на проекты после завершения текущих планов
по скиллу.

## Первый запуск

Windows:

```powershell
cd C:\path\to\your-project
openspec init --tools opencode --scope project
```

Ubuntu / macOS:

```bash
cd /path/to/your-project
openspec init --tools opencode --scope project
```

В чате OpenCode:

```text
инициализируй проект через scrum-crew
```

Скилл проведёт через стадию Init:

1. Product Goal, пользователь, главный сценарий, метрика, non-goals.
2. Стек, ADR, `verify`, CI, preview.
3. Репозиторий, защищённый `main`, merge train, `.scrum/`;
   `crew-loop init`, `.scrum/loop.json`, `crew-loop validate`.
4. Первый change — walking skeleton.

Затем:

```text
запусти спринт через scrum-crew
```

## Рантайм контрольного цикла

С v0.8.0 `crew-loop` — единственный контрольный цикл сборки. Он лежит в
`.opencode/skills/scrum-crew/runtime/` и исполняет цикл кодом: задачи из
`board.json`, worktree, worker/reviewer через `opencode run`,
verify/RED-проба, строгий frontmatter ревью, merge train, бюджет,
`resume`, вопросы и human gates. Установщик копирует runtime вместе с
`.opencode/`.

```bash
node .opencode/skills/scrum-crew/runtime/src/cli.ts init
# заполнить .scrum/loop.json: commands.verify, commands.redProbe и др.
node .opencode/skills/scrum-crew/runtime/src/cli.ts validate
node .opencode/skills/scrum-crew/runtime/src/cli.ts run --sprint 1 --dry-run
node .opencode/skills/scrum-crew/runtime/src/cli.ts run --sprint 1
```

Наблюдать за циклом можно локально в браузере: `crew-loop ui` поднимает
на `127.0.0.1:4780` страницу с двумя вкладками. «Офис» показывает роли,
этапы, последние действия ботов и события по данным `.scrum`;
«Хронология» — чёрно-белое полотно этапов выбранного запуска с осью
времени, статусами, прокруткой, зумом и карточками событий. Интерфейс
только читает состояние и ничего не отправляет по сети; флаги `--port N`
и `--no-open` описаны в `docs/runtime/CLI.md`.

Скилл ведёт Init, планирование и церемонии; сборка без
`.scrum/loop.json` не стартует. Ручной LLM-оркестратор архивный: его
инструкции лежат в `.opencode/skills/scrum-crew/legacy/0.7.0/` и не
читаются активным агентом. Документация:

- `docs/runtime/README.md` — зачем и quick start;
- `docs/runtime/CLI.md`, `CONFIG.md`, `OPERATIONS.md` — команды, ключи,
  runbook;
- `docs/runtime/ARCHITECTURE.md`, `CONTRACTS.md`, `SECURITY.md`,
  `TESTING.md`, `MIGRATION.md`, `DECISIONS.md`.

## Обновление существующего проекта

Скилл не обновляется автоматически. Обновление — только между спринтами
и отдельным PR.

В OpenCode: команда «обнови скилл» → режим Upgrade. Подробная процедура —
`.opencode/skills/scrum-crew/references/upgrade.md`; migration notes
v0.4.0 → v0.5.0 — в `CHANGELOG.md` и разделе 9.1 `upgrade.md`.
v0.11.0 — публичные правила и санитизация, роль в brief, preflight,
close-валидатор, planning в офисе без run, политика размера PR, pause/resume
без wall-clock, golden-проверка upgrade; migration — `docs/runtime/MIGRATION.md`.
v0.10.0 — вкладка «Хронология» в `crew-loop ui`, история запусков и
`/api/history`; migration не требуется.
v0.9.0 — локальный офис `crew-loop ui` и потоковые логи шагов; migration
не требуется.
v0.8.0 — ручной режим архивный, активный скилл ведёт планирование и
церемонии, сборка только через `crew-loop`; migration —
`docs/runtime/MIGRATION.md`.
v0.7.0 — рантайм `crew-loop`; migration — `docs/runtime/MIGRATION.md`.
v0.6.1 — журнал мотивов и `motif-check.sh`, migration не требуется.
v0.6.0 — роль Copywriter и анти-слоп-гейт.

Установленная версия — `.opencode/skills/scrum-crew/VERSION`. Установщик
копирует скилл и агентов, но не трогает `.scrum/`, `openspec/`, `docs/`
и код проекта. После обновления удалите старые папки скилла и обновите
`opencode.json`, если в нём были старые skill-id.

### Обновление до v0.11.0

1. Сделайте backup `.opencode` и golden-файл `.scrum/upgrade-golden.json`
   для проектных блоков (см. `references/upgrade.md` §5.1).
2. Установите `v0.11.0` установщиком без `--with-scaffold`.
3. Сравните весь `.opencode` с backup, восстановите проектные блоки и
   выполните `node .opencode/skills/scrum-crew/runtime/src/cli.ts check-upgrade`.
4. Для ready-задач добавьте `role` в brief; `gates.sizeExemptPaths` в
   `.scrum/loop.json` можно заменить на `gates.sizePolicy` (старый ключ
   мигрируется при загрузке).
Подробности — `CHANGELOG.md` и `docs/runtime/MIGRATION.md`.

### Обновление до v0.10.0

Breaking changes и миграция не требуются. Обновляйте скилл между спринтами,
отдельным PR, без `--with-scaffold`.

Ubuntu / macOS / WSL:

```bash
git -C /path/to/scrum-crew fetch --tags
git -C /path/to/scrum-crew checkout v0.10.0
cd /path/to/your-project
/path/to/scrum-crew/install.sh .
cat .opencode/skills/scrum-crew/VERSION   # 0.10.0
```

Windows PowerShell:

```powershell
git -C C:\path\to\scrum-crew fetch --tags
git -C C:\path\to\scrum-crew checkout v0.10.0
cd C:\path\to\your-project
C:\path\to\scrum-crew\install.cmd -Target .
```

После установки откройте `crew-loop ui` и вкладку «Хронология» (подробности —
`docs/runtime/CLI.md`).

### Установка обновления до v0.9.0

Breaking changes и миграция не требуются. Обновляйте скилл между спринтами,
отдельным PR, без `--with-scaffold`.

Ubuntu / macOS / WSL:

```bash
git -C /path/to/scrum-crew fetch --tags
git -C /path/to/scrum-crew checkout v0.9.0
cd /path/to/your-project
/path/to/scrum-crew/install.sh .
cat .opencode/skills/scrum-crew/VERSION   # 0.9.0
```

Windows PowerShell:

```powershell
git -C C:\path\to\scrum-crew fetch --tags
git -C C:\path\to\scrum-crew checkout v0.9.0
cd C:\path\to\your-project
C:\path\to\scrum-crew\install.cmd -Target .
```

После установки локальный офис запускается командой `crew-loop ui`
(подробности — `docs/runtime/CLI.md`). Проекты на версиях ниже `v0.8.0`
сначала проходят раздел ниже.

### Установка обновления до v0.8.0

Обновляйте скилл между спринтами, отдельным PR, без `--with-scaffold`.
Сначала остановите активный ран `crew-loop`, если он есть.

Ubuntu / macOS / WSL:

```bash
git -C /path/to/scrum-crew fetch --tags
git -C /path/to/scrum-crew checkout v0.8.0
cd /path/to/your-project
/path/to/scrum-crew/install.sh .
```

Windows PowerShell:

```powershell
git -C C:\path\to\scrum-crew fetch --tags
git -C C:\path\to\scrum-crew checkout v0.8.0
cd C:\path\to\your-project
C:\path\to\scrum-crew\install.cmd -Target .
```

Проверка после установки:

```bash
cat .opencode/skills/scrum-crew/VERSION   # 0.8.0
node .opencode/skills/scrum-crew/runtime/src/cli.ts --help
test ! -e .opencode/skills/scrum-crew/legacy/0.7.0/SKILL.md
```

Удалите устаревшие активные файлы, перенесённые в архив:

```bash
rm -f \
  .opencode/skills/scrum-crew/references/orchestrator.md \
  .opencode/skills/scrum-crew/assets/pr.md \
  .opencode/skills/scrum-crew/assets/task.md
rm -rf .opencode/skills/sprint-crew
```

Затем выполните миграцию по `docs/runtime/MIGRATION.md`: `crew-loop init`
(если конфига ещё нет), заполнить `.scrum/loop.json`, добавить YAML
frontmatter в brief'ы, перевести нужные задачи в `ready`, выполнить
`validate` и `run --dry-run`. Архив
`.opencode/skills/scrum-crew/legacy/0.7.0/` не читается активным агентом.
Для отката установите тег `v0.7.0` тем же установщиком.

## Структура

```
.opencode/
  skills/scrum-crew/
    SKILL.md              # вход: режимы, цикл, гейты
    VERSION               # установленная версия
    references/
      init.md             # стадия 0: продукт, стек, delivery, crew-loop
      upgrade.md          # обновление скилла в проекте
      scrum.md            # правила и артефакты
      roles.md            # 15 ролей + on-demand
      copywriting.md      # голос, анти-слоп, инструменты, обучение
      cycle.md            # планирование, церемонии, обзор, ретро, close
      context.md          # карта входа, progressive disclosure, brief
      communication.md    # шина и протоколы
      openspec.md         # change-поток и гейты
      git-quality.md      # качество, безопасность, a11y/perf, review
      failure-modes.md    # сбои контекста и эскалации crew-loop
      audit.md            # мета-аудит: готовность, скоринг, находки
    scripts/
      slop-check.sh       # проверка готового текста на штампы и давление
      motif-check.sh      # повторяющиеся мотивы по корпусу текстов
    runtime/              # crew-loop: рантайм контрольного цикла
      package.json
      tsconfig.json
      src/                # cli, loop, gates, adapters, store, git, github, ui
      ui/                 # статика crew-loop ui: офис и хронология (без сборки)
      test/               # node:test, fake-адаптер, fixture-тесты
      examples/           # loop.json и fixture-проект
    assets/               # context, brief, report, sprint, daily, review,
                          # review-task, retro, handoff, audit
    legacy/               # архив ручного режима; активный агент не читает
      README.md
      0.7.0/              # полный снимок SKILL-0.7.0, references, assets,
                          # agents, docs/SCHEME-0.7.0
  agents/
    scrum-orchestrator.md
    scrum-worker.md
    scrum-reviewer.md
    scrum-security-reviewer.md
    scrum-methodology-auditor.md
template/                  # каркас проекта для Init
  .scrum/README.md         # карта входа (INIT)
docs/                      # дизайн, SCHEME.md, RAPTOR-v0.5.md, 100 источников
  runtime/                 # документация crew-loop (10 файлов)
.scrum/                    # dry-run пример карты и task workspace
                           # (не ставится)
install.ps1
install.sh
```

## Как это работает

```
Init → Planning → crew-loop run → Review → Retro → Close → Sprint 2 → …
```

Спринт:

```
INIT → PLANNING → READY → BUILDING (crew-loop) → REVIEW → RETRO → CLOSED
```

Схема работы — `docs/SCHEME.md`: вход, цикл, задача, артефакты, гейты.

Гейт — команда + exit code + evidence. «Зелёно» без вывода не
принимается.

## Карта входа

```
AGENTS.md                                  проект
.scrum/README.md                           спринт: phase, goal, gate, tasks
.scrum/sprints/NN/tasks/<id>/brief.md      задача: AC, owns, evidence
```

- `.scrum/README.md` до run готовит планировщик, во время run обновляет
  только `crew-loop`, на границах церемоний после run — SM. Это ссылки и
  снимок, не склад фактов.
- Brief/report/handoff/evidence живут в task-папке с frontmatter; во время
  run чекпоинты лежат в `.scrum/runs/<id>/checkpoints/`.
- Task review — `.scrum/reviews/NN-<task>-r<n>.md` со строгим frontmatter;
  T2 требует security-review.
- PR задачи правит host-файл или пишет `No doc change: <причина>`.
- Ревью проверяет drift и «обещание теста = ссылка на тест».
- Dry-run пример — `.scrum/sprints/99/` в репозитории скилла.

Подробно — `.opencode/skills/scrum-crew/references/context.md`.

## Роли

| Роль | Зона |
|---|---|
| Product Owner | ценность, порядок, Goal, приёмка |
| Scrum Master | процесс, доска, дейли, препятствия |
| Architect | контракты, ADR, границы capability |
| Fullstack / Integrator | сквозной срез, интеграция |
| Frontend | UI, состояние, a11y, perf |
| Backend | API, authz, jobs, данные |
| Data / DB | схема, миграции, откат |
| QA | стратегия тестов, e2e, quality gates |
| Tester | exploratory, устройства, edge cases |
| DevSecOps / SRE | CI, секреты, IaC, наблюдаемость |
| White Hacker | threat model, abuse cases, red team |
| Designer | UX/UI, дизайн-система, a11y |
| Copywriter | голос, сообщения, тексты, мотивы, анти-слоп |
| User Proxy | персоны, сценарии, гипотезы |
| Delivery / PM | зависимости, риски, релизы |
| Growth / Content | запуск, каналы, SEO, кампании; on-demand |
| Support / Community | тикеты, отзывы, churn; on-demand |
| Legal / Privacy | комплаенс, PII, cookies; on-demand, вето |
| Methodology Auditor | качество методологии; on-demand, только при материалах |

## Аудит методологии

Запускается вручную («аудит методологии») или после 3-го закрытого
спринта. Сначала проверяет готовность:

- **pilot:** ≥ 1 спринт, ≥ 5 merged задач, есть retro и метрики;
- **full:** ≥ 3 спринта, ≥ 20 merged, ≥ 20 событий, 2+ ретро.

Нет материалов — `No audit: insufficient material`, отчёт не создаётся.
Read-only; 1–3 находки с доказательством, root cause, owner и метрикой;
изменения — через ADR/PR. Нет эффекта два аудита — роль удаляется.
Метрики контекста: discovery/activation, durable brief/handoff, trace,
drift, stale claims, rework из-за контекста; оценка — по конечному
состоянию и чекпоинтам.

## On-demand шляпы

- **Growth / Content** — запуск, каналы, SEO, соцсети, email, PR; тексты —
  у Copywriter.
- **Support / Community** — тикеты, отзывы, FAQ, churn.
- **Legal / Privacy** — PII, cookies, ToS, DPA; вето на релиз, но не
  замена юристу.

Copywriter — постоянная роль, не on-demand: голос нужен каждому PBI, где
есть текст.

Эти шляпы не входят в постоянный состав: активируются под конкретный PBI,
не имеют дейли и своего бэклога. Задачи — через PO. Если шляпа не
активировалась 3 спринта — удалить.

## Принципы

- Один продукт, один бэклог, один монорепозиторий.
- Роль — шляпа, не отдельный репозиторий.
- Один owner на задачу; остальные — reviewer/consultant.
- Автор не ревьюит себя и не мержит свой PR.
- Поведение — в OpenSpec; причины — в docs; реализация — в коде.
- Один факт — один файл.
- Полный автопилот внутри; человек — только аварийный контур.

## Raptor-рефакторинг

Скилл прошёл Raptor-рефакторинг: вопрос требований → удаление →
упрощение → ускорение → автоматизация.

| Метрика | До Raptor | v0.3 |
|---|---:|---:|
| Файлов | 21 | 19 |
| Строк | 1406 | 1506 |
| Слов | 7909 | 8885 |
| SKILL.md | 180 | 159 |
| Шаблонов | 11 | 7 |

Масса почти не выросла, хотя добавлены Init и мета-аудит; SKILL и число
шаблонов сокращены. Подробности — `docs/RAPTOR-SKILL.md`.

### Линия v0.5: поколение 1 → 2

| Метрика | v0.5.0 | v0.5.1 |
|---|---:|---:|
| Файлов в скилле | 24 | 24 |
| Строк | 3645 | 3455 |
| Слов | 17698 | 16512 |
| SKILL.md | 343 | 271 |
| References | 2623 | 2516 |
| Assets | 679 | 668 |

Поведение и гейты не менялись: сокращены дубли, добавлена схема
`docs/SCHEME.md`. Подробности — `docs/RAPTOR-v0.5.md`.

## Ограничения

- Merge queue GitHub требует organization; для личного репозитория
  используется merge train.
- Protected branches на приватном репозитории могут требовать GitHub Pro.
- Синтетический пользователь не заменяет живую проверку владельца.
- Рантайм `crew-loop` исполняет одну задачу за раз, поддерживает только
  транспорт `opencode run` и требует Node.js 26+.
- Ручной LLM-оркестратор архивный и не поддерживается; его инструкции
  сохранены в `legacy/0.7.0` только для истории и отката.

## Лицензия

MIT. См. `LICENSE`.
