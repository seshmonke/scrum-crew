---
name: scrum-crew
description: "Проводит Init, планирование и церемонии Scrum-команды агентов: продукт, спринт, роли, OpenSpec, обзор, ретро, аудит и обновление скилла; сборку задач исполняет crew-loop. Использовать по командам «инициализируй проект», «запусти спринт», «через scrum-crew», «через sprint-crew», «спланируй спринт», «проведи ретро», «обнови скилл», «обнови scrum-crew», «перейди на новую версию», «аудит методологии»."
---

# Scrum Crew

Скилл ведёт Init, планирование и церемонии Scrum-команды агентов.
Контрольный цикл сборки исполняет детерминированный рантайм `crew-loop`.
Роли — субагенты, поведение — `openspec/`, правила проекта — `AGENTS.md`.

Вход: `AGENTS.md` → `.scrum/README.md` → `brief.md` задачи. Карта, а не
весь репозиторий: 3–5 ссылок под задачу.

## Режимы

| Режим | Команда | Что делает |
|---|---|---|
| Init | «инициализируй проект» | продукт → стек → delivery → walking skeleton |
| Sprint planning | «запусти спринт», «спланируй спринт» | Goal, PBI, change, brief'ы, board → `crew-loop` |
| Ceremonies | «обзор», «ретро», «закрой спринт» | обзор, ретро, закрытие, синхронизация trace |
| Upgrade | «обнови скилл» | версия → changelog → установка → проверка |
| Audit | «аудит методологии» | качество процесса при наличии материалов |
| Single task | обычная задача | планирование и `crew-loop` без спринта |

Пока Init не закрыт, спринт не начинается.

## Навигация по references

Читать только нужный файл:

| Ситуация | Файл |
|---|---|
| Init продукта, стека, delivery, walking skeleton | `references/init.md` |
| Планирование, дейли, обзор, ретро, закрытие | `references/cycle.md` |
| Карта входа, brief, контекст, свежесть | `references/context.md` |
| Роли и границы записи | `references/roles.md` |
| OpenSpec change, DoR/DoD, archive, drift | `references/openspec.md` |
| DoD, security, a11y, perf, review-чеклист | `references/git-quality.md` |
| Сбои контекста и эскалации рантайма | `references/failure-modes.md` |
| Шина, sync/focus, протоколы общения | `references/communication.md` |
| Правила Scrum и метрики | `references/scrum.md` |
| Голос, тексты, анти-слоп, мотивы | `references/copywriting.md` |
| Аудит методологии | `references/audit.md` |
| Обновление скилла | `references/upgrade.md` |

## Рантайм

Сборка идёт только через `crew-loop`:

```bash
node .opencode/skills/scrum-crew/runtime/src/cli.ts validate
node .opencode/skills/scrum-crew/runtime/src/cli.ts close --sprint N --dry-run
node .opencode/skills/scrum-crew/runtime/src/cli.ts metrics --sprint N
node .opencode/skills/scrum-crew/runtime/src/cli.ts run --sprint N --dry-run
node .opencode/skills/scrum-crew/runtime/src/cli.ts run --sprint N
node .opencode/skills/scrum-crew/runtime/src/cli.ts check-upgrade
```

- Рантайм сам выбирает задачи, создаёт worktree, запускает worker и
  reviewer, проверяет diff/owns/защищённые пути/артефакты/RED/verify,
  разбирает review frontmatter, ведёт ретраи, бюджет, merge train и STOP.
- Во время активного run только рантайм пишет `state.json`, `board.json`,
  `events.jsonl`, `budget.json`, `.scrum/README.md`, `locks/`, `runs/`.
- Не запускать сборку вручную и не запускать второй ран параллельно.
- Вопросы worker'а: временный `question.md` в task-папке → канонический
  `.scrum/questions/NN.md` (ссылка в `board.json` и событиях), ответ —
  `crew-loop answer <id> --text ...`.
- Human gates: `human_gates` в brief, закрытие — `crew-loop approve <task>`.
- Пауза, остановка, ошибка: `crew-loop status`, затем `resume`, `stop`,
  `answer` или `approve`.
- Без `.scrum/loop.json` сборка не стартует: Init обязан выполнить
  `crew-loop init`, заполнить `.scrum/loop.json` и пройти
  `crew-loop validate`. Ручного fallback нет.
- Команды и exit codes: `runtime/README.md` и `cli.ts --help`.

Контракты файлов и runbook в репозитории scrum-crew — `docs/runtime/`.

## Init

Стадия 0, не спринт. Подробно — `references/init.md`.

1. **Продукт:** Goal, пользователь, главный сценарий, метрика, скоуп,
   non-goals, риски → `docs/concept/product.md`.
2. **Фундамент:** стек, ADR, `verify`, CI, preview, секреты.
3. **Delivery:** репозиторий, защищённый `main`, review-gate, `.scrum/`,
   `openspec init`, `crew-loop init`, настройка `.scrum/loop.json`.
4. **Первый change:** walking skeleton — healthcheck → экран → API → БД →
   preview. Не sprint 0 и не «вся инфраструктура».

Гейт: владелец подтвердил Goal, сценарий, метрику, non-goals; `verify`
работает; preview открывается; первый change создан; `.scrum/README.md`
существует; `crew-loop validate` проходит; фаза `INIT` и ссылки живые.
Только после этого — команда на Sprint 1.

## Планирование спринта

Подробно — `references/cycle.md`.

1. PO: Tier T0/T1/T2, Sprint Goal, порядок PBI, риски.
2. Behavior-changing PBI → OpenSpec change; `openspec validate <id> --strict`.
3. PO, Architect, QA, White Hacker, Designer, Copywriter готовят контракты,
   сценарии и evidence-план.
4. SM фиксирует `.scrum/sprints/NN/sprint.md`, `.scrum/README.md`.
5. На задачу — `.scrum/sprints/NN/tasks/<id>/brief.md` с обязательным
   YAML frontmatter (`task`, `sprint`, `slug`, `tier`, `change`, `role`,
   `owns`, `human_gates`; `skills` — при необходимости). `role` — slug
   карточки из `references/roles.md`, для новых `ready`-задач обязателен.
   Шаблон — `assets/brief.md`.
6. В `board.json` задачи получают `status: "ready"`, `sprint`, `brief`,
   `depends_on`.
7. Проверка: `openspec validate`, `crew-loop validate`,
   `crew-loop run --sprint N --dry-run`. Preflight ловит пересечение
   `owns:`/`protectedPaths`, контрактные поля без shared/API-схемы (нужен
   residual PBI с owner/сроком) и time-dependent тесты.

Направление пусто — стоп и вопрос владельцу. Продукт, стек и состав
спринта не выдумывать.

## Сборка

Волны планирования: контракты → фундамент → вертикальные срезы →
полировка. Исполнение — `crew-loop run --sprint N`.

Рантайм проходит фазы задачи: `PREPARING → WORKING → VERIFYING →
REVIEWING → MERGING → DONE`; исправления — `FIXING`, остановки — `PAUSED`,
`DEFERRED`, `BLOCKED`. Он требует валидный brief, `owns:`, артефакты
`report.md`, `handoff.md`, `evidence/`, RED-пробу для T1/T2, `verify`,
APPROVE-артефакт reviewer'а и security-review для T2.

Во время run не редактировать состояние, доску, карту, review-файлы и
worktree вручную. После завершения run артефакты задачи лежат в
`.scrum/sprints/NN/tasks/<id>/`, review — в `.scrum/reviews/`.

## Обзор, ретро, закрытие

Подробно — `references/cycle.md`.

- **Обзор спринта:** демо Done-инкремента, QA прогоняет ATDD, PO —
  ACCEPT/REJECT с причиной. SM синхронизирует trace-таблицу `sprint.md` с
  `board.json`, `events.jsonl` и review-артефактами. Шаблон —
  `assets/review.md`, путь — `.scrum/sprints/NN/review.md`.
- **Ретро:** 3 что сработало, 3 что мешало, 1–2 действия с owner и сроком.
- **Закрытие:** `crew-loop close --sprint N --dry-run` автоматически
  проверяет done-задачи, `state.sprint`, `task_done` = board, устойчивые
  артефакты, passing verify evidence (`result: PASS`, `exit: 0`, `head`),
  review `task`/`round`/`reviewer` и APPROVE (+ security для T2), residual
  PBI для `[ ]` в `tasks.md`, ссылки и trace. Ручные гейты — задачи `[x]`,
  запуск `verify`, `openspec validate --all --strict`, архив changes,
  закрытие долга/postmortem. Вне активного run SM переводит `state.json` в
  `CLOSED`, обновляет карту входа и `sprint.md`; следующий спринт — только
  по команде.

## Роли

15 карточек + on-demand hats — индекс `references/roles.md`, карточки в
`references/roles/<slug>.md`. Границы записи:

- Роль — шляпа; один owner на задачу.
- Автор не ревьюит себя; рантайм не даёт агентам push/merge/PR.
- Reviewer пишет `.scrum/reviews/NN-<task>-r<n>.md` со строгим YAML
  frontmatter: `task`, `verdict`, `pr`, `round`, `reviewer`, `head`,
  `blocking`; `head` — полный SHA проверенного коммита.
- Security-reviewer для Tier из `gates.securityReviewTiers` (по умолчанию
  T2) пишет `.scrum/reviews/NN-<task>-security-r<n>.md` в том же формате.
  Повторный раунд по умолчанию идёт в delta-режиме; подробности —
  `references/git-quality.md`, `assets/review-task.md`, `docs/runtime/`.
- Worker пишет код, тесты, `report.md`, `handoff.md`, `evidence/`, не
  делает commit/push/PR; коммит и merge выполняет рантайм.
- Human gates: концепт, прод, секреты, безопасность, внешние гейты —
  только человек через `crew-loop approve`.
- On-demand шляпы: Growth/Content, Support/Community, Legal/Privacy —
  только под PBI, без своего бэклога; Legal — вето на релиз.
- Copywriter владеет голосом и текстами; Growth — каналами и метрикой.

## OpenSpec

Подробно — `references/openspec.md`.

- Поведение пользователя/API — change; `openspec/specs/` меняется только
  через archive.
- DoR: proposal, Tier, delta specs, сценарии, `validate --strict`.
- Apply — worker в task worktree через `crew-loop`; менять только
  `tasks.md` и границы change.
- DoD: `verify-change` + archive + `validate --all --strict`.
- Archive — после merge, отдельным PR в конце цикла.
- Trace: task → change → PR → review → evidence → status; таблица
  обновляется на обзоре/закрытии из `board.json` и событий.
- Один change — один PBI; одна capability — один активный change на волну.

## Аудит и обновление

- **Аудит методологии:** `references/audit.md`; только при материалах,
  read-only, 1–3 находки с доказательством, owner и метрикой.
- **Обновление скилла:** `references/upgrade.md`; только между спринтами,
  по команде владельца, отдельным PR. Версия —
  `.opencode/skills/scrum-crew/VERSION`; установка — установщиком без
  `--with-scaffold`. После установки — diff всего `.opencode` с backup,
  восстановление проектных блоков и `crew-loop check-upgrade` по
  `.scrum/upgrade-golden.json`. Migration notes — в `CHANGELOG.md` и
  `docs/runtime/MIGRATION.md`.

## Куда писать

| Что | Куда | Кто |
|---|---|---|
| Карта входа | `.scrum/README.md` | планировщик до run; рантайм во время run; SM на границах спринта |
| Goal, PBI, trace | `.scrum/sprints/NN/sprint.md` | SM/PO |
| Brief | `.scrum/sprints/NN/tasks/<id>/brief.md` | планировщик |
| Отчёт, handoff, evidence | `.scrum/sprints/NN/tasks/<id>/` | worker |
| Review задачи | `.scrum/reviews/NN-<task>-r<n>.md` | reviewer |
| Security review | `.scrum/reviews/NN-<task>-security-r<n>.md` | security-reviewer |
| Вопрос | `.scrum/questions/NN.md` (сигнал — временный `question.md` в task-папке) | рантайм по сигналу worker |
| Human approval | `.scrum/approvals/<task>.json` | `crew-loop approve` |
| Дейлик, обзор, ретро | `.scrum/sprints/NN/daily.md`, `review.md`, `retro.md` | SM |
| Состояние, доска, события, бюджет | `.scrum/state.json`, `board.json`, `events.jsonl`, `budget.json` | рантайм во время run; state/board планировщик до run |
| Поведение | `openspec/specs/`, `openspec/changes/` | PO/Architect/QA |

## Чек-лист

- [ ] Init закрыт: Goal, сценарий, метрика, non-goals.
- [ ] `verify` работает; контракты смержены.
- [ ] `.scrum/loop.json` настроен; `crew-loop validate` проходит.
- [ ] У PBI есть change или `No spec change: <причина>`.
- [ ] Brief'ы имеют обязательный YAML frontmatter; `owns:` и `tier`
      заполнены; human gates перечислены.
- [ ] Задачи в `board.json` имеют `status: ready`, `sprint`, `brief`,
      `depends_on`.
- [ ] `.scrum/README.md` свежая: phase/sprint/active tasks совпадают с
      `state.json`/`board.json`; ссылки живые.
- [ ] Сборка запускается через `crew-loop run`; ручной диспатч и merge не
      используются.
- [ ] Во время run состояние, доска, карта, review и worktree не правятся
      вручную.
- [ ] Вопросы закрыты через `crew-loop answer`, human gates — через
      `crew-loop approve`.
- [ ] У задачи есть durable-папка `.scrum/sprints/NN/tasks/<id>/` с brief,
      report, handoff, evidence.
- [ ] Review-артефакт в `.scrum/reviews/` с task id, round, reviewer,
      head, verdict и blocking; для T2 есть security-review.
- [ ] `verify` прогнан рантаймом; evidence лежит в `evidence/`.
- [ ] Мерж последовательный; main зелёный; force push не использовался.
- [ ] Trace-таблица синхронизирована на обзоре/закрытии.
- [ ] Change заархивирован; спека обновлена.
- [ ] Дейлик, обзор, ретро записаны.
- [ ] Tier T0/T1/T2 записан; T0 не требует TDD/ATDD, e2e и archive.
- [ ] Для T1/T2 есть ATDD happy/error, RED-evidence и e2e главного
      сценария.
- [ ] T2: threat model, contract/property, runbook/rollback; SLO/логи;
      security-review APPROVE.
- [ ] Долг P3 имеет owner/срок; P0/P1 — postmortem; исключения закрыты.
- [ ] Следующий спринт не начат без команды владельца.

## Файлы

- `references/` — init, upgrade, scrum, roles, copywriting, cycle,
  context, communication, openspec, git-quality, failure-modes, audit.
- `assets/` — context, brief, report, sprint, daily, review, review-task,
  retro, handoff, audit.
- `runtime/` — `crew-loop`: единственный контрольный цикл сборки.
- `scripts/` — `slop-check.sh`, `motif-check.sh`.
- `VERSION` — установленная версия скилла.
