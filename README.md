# Scrum Crew

Переиспользуемая методология Scrum-команды агентов для веб-разработки.
Одна команда, 15 ролей, спринт 4–8 часов, OpenSpec для поведения,
монорепозиторий, последовательный merge train.

Статус: **v0.13.0**. Продукт и стек не входят — они определяются на стадии
Init в каждом проекте. Сборку задач исполняет `crew-loop`; ручной
LLM-оркестратор заменён детерминированным рантаймом.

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
- Поддерживаемые платформы: **Linux, macOS и WSL2**. Нативный Windows не
  поддерживается; используйте WSL2.

## Установка

### Linux / macOS / WSL2

Ubuntu 22.04+, macOS и WSL2. Нужны `git`, `curl`, `bash`. Нативный Windows
не поддерживается: запускайте установку внутри WSL2.

```bash
# 1. OpenSpec (standalone, без Node)
curl -fsSL https://openspec.dev/cli/install.sh | sh

# 2. Скилл
git clone https://github.com/seshmonke/scrum-crew.git
cd /path/to/your-project
chmod +x /path/to/scrum-crew/install.sh
/path/to/scrum-crew/install.sh . --with-scaffold
```

`install.sh` — bash-скрипт. Он требует Node.js 26+, копирует только
активные файлы скилла и агентов, без тестов, примеров и dev-зависимостей.
Перед обновлением он делает backup `.opencode/backup-*`, ведёт
`INSTALL_MANIFEST` и удаляет только устаревшие файлы из прошлого manifest,
сохраняя пользовательские файлы. Если `openspec` не в PATH, добавьте
строку, которую напечатает установщик (обычно
`export PATH="$HOME/.local/bin:$PATH"`), и откройте новый терминал.

### Вручную

Скопировать `.opencode/skills/scrum-crew/` и `.opencode/agents/scrum-*.md`
в `.opencode/` проекта.

### Миграция с `sprint-crew`

Репозиторий и скилл переименованы в `scrum-crew`. Старые ссылки на
GitHub редиректятся, но установленную копию нужно обновить вручную:

1. Переустановите скилл установщиком `install.sh` — он обновит и
   `.opencode/skills/scrum-crew/`, и `.opencode/agents/scrum-*.md` — или
   скопируйте и то и другое вручную.
2. Удалите старую папку `.opencode/skills/sprint-crew/`, иначе OpenCode
   увидит две версии скилла.
3. Команда «через sprint-crew» пока принимается как legacy; новая —
   «через scrum-crew».
4. Если в `opencode.json` есть правила для skill-id `sprint-crew`,
   замените их на `scrum-crew`.

Новая версия раскатывается на проекты после завершения текущих планов
по скиллу.

## Первый запуск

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
`.scrum/loop.json` не стартует. Ручной LLM-оркестратор удалён из поставки;
история доступна в git-теге `v0.7.0`. Документация:

- `docs/runtime/README.md` — зачем и quick start;
- `docs/runtime/CLI.md`, `CONFIG.md`, `OPERATIONS.md` — команды, ключи,
  runbook;
- `docs/runtime/ARCHITECTURE.md`, `CONTRACTS.md`, `SECURITY.md`,
  `TESTING.md`, `MIGRATION.md`, `DECISIONS.md`.

## Обновление существующего проекта

Скилл не обновляется автоматически. Обновление — только между спринтами
и отдельным PR, установщиком без `--with-scaffold`.

В OpenCode: команда «обнови скилл» → режим Upgrade. Полная процедура и
rollback — `.opencode/skills/scrum-crew/references/upgrade.md`. История
версий — `CHANGELOG.md`; миграция данных и конфигурации —
`docs/runtime/MIGRATION.md`. Установленная версия —
`.opencode/skills/scrum-crew/VERSION`.

Установщик копирует только активные файлы скилла и агентов и не трогает
`.scrum/`, `openspec/`, `docs/` и код проекта. После обновления удалите
старые папки скилла (`sprint-crew`) и обновите `opencode.json`, если в нём
были старые skill-id.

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
      roles.md            # индекс ролей
      roles/<slug>.md     # 21 отдельная карточка роли (загружается одна)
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
      test/               # node:test, fake-адаптер, fixture-тесты (не ставится)
      examples/           # loop.json и fixture-проект (не ставится)
    assets/               # context, brief, report, sprint, daily, review,
                          # review-task, retro, handoff, audit
  agents/
    scrum-orchestrator.md
    scrum-worker.md
    scrum-reviewer.md
    scrum-security-reviewer.md
    scrum-methodology-auditor.md
template/                  # каркас проекта для Init
  .scrum/README.md         # карта входа (INIT)
docs/                      # дизайн, SCHEME.md, RAPTOR-v0.13.md, 100 источников
  runtime/                 # документация crew-loop (10 файлов)
.scrum/                    # dry-run пример карты и task workspace
                           # (не ставится)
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
- Task review — `.scrum/reviews/NN-<task>-r<n>.md` со строгим frontmatter,
  включая `head` — полный SHA проверенного коммита; T2 требует security-review.
  Раунд 1 полный, повторные по умолчанию delta; события и `crew-loop metrics`
  дают телеметрию ревью. Подробности — `docs/runtime/CONTRACTS.md` и `CONFIG.md`.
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
- Ручной LLM-оркестратор не поддерживается; его история доступна в
  git-теге `v0.7.0`.

## Лицензия

MIT. См. `LICENSE`.
