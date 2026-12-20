# Схема работы scrum-crew

Карта, не склад. Детали — в `references/` скилла и `docs/runtime/`. Сборку
задач исполняет `crew-loop`; активный скилл ведёт Init, планирование и
церемонии. Ручной режим до v0.8.0 — архив в
`.opencode/skills/scrum-crew/legacy/0.7.0/`, активным агентом не читается.

## 1. Вход и контекст

```mermaid
flowchart TD
  A["AGENTS.md<br/>проект: правила, команды"] --> B[".scrum/README.md<br/>phase, sprint, active tasks, active run"]
  B --> S["state.json<br/>phase, sprint, active_run"]
  B --> Bd["board.json<br/>задачи, статус, PR, зависимости"]
  B --> Sp["sprint.md<br/>Goal, PBI, trace"]
  Br["brief.md<br/>frontmatter + AC, owns, evidence"] --> Ch["openspec change<br/>или No spec change"]
  Br --> Dod["docs/quality/dod.md"]
  Br --> Ev["report.md + evidence/<br/>+ review"]
  Ev --> Rt["crew-loop<br/>гейты, ревью, merge"]
```

- Навигация — два уровня: `AGENTS.md` → `.scrum/README.md`; задача —
  `brief.md` с обязательным YAML frontmatter.
- Карту до run готовит планировщик, во время run обновляет только
  `crew-loop`, на границах церемоний после run — SM.
- Ответ нового агента — ≤ 3 ссылки: README → brief → change/`No spec
  change`; evidence лежит в task-папке и `.scrum/runs/` (чекпоинты).

## 2. Жизненный цикл спринта

```mermaid
stateDiagram-v2
  [*] --> INIT
  INIT --> PLANNING: product + delivery gate
  PLANNING --> READY: briefs + board ready + validate
  READY --> BUILDING: crew-loop run
  BUILDING --> REVIEW: run finished
  REVIEW --> RETRO: PO ACCEPT
  REVIEW --> PLANNING: PO REJECT / новые задачи
  RETRO --> CLOSED
  BUILDING --> PAUSED: вопрос / gate / лимит / бюджет
  PAUSED --> BUILDING: answer / approve / resume
```

- Спринт = 4–6 циклов по 60–90 минут; дейлик — на границе цикла.
- `crew-loop` исполняет одну задачу за раз; параллельный merge запрещён.
- Ручной диспатч, worktree, merge train, ретраи и STOP в активном скилле
  не выполняются.

## 3. Задача в crew-loop

```mermaid
sequenceDiagram
  participant R as crew-loop
  participant G as Git worktree
  participant W as Worker (OpenCode)
  participant V as Verify/RED
  participant Rev as Reviewer (OpenCode)
  participant GH as GitHub/local main

  R->>G: worktree add -b task/<id>-<slug>
  R->>W: brief + owns + артефакты
  W-->>R: exit code + report/handoff/evidence
  R->>G: commit изменений задачи
  R->>V: owns, protected, размер, RED, verify
  V-->>R: exit code + evidence
  R->>Rev: brief, diff, report, evidence
  Rev-->>R: .scrum/reviews/NN-<task>-r<n>.md
  R->>V: rebase/merge base + повторный verify
  R->>GH: push + PR + label + checks
  R->>GH: squash-merge
  R->>R: board done, events, cleanup worktree
```

- `brief.md` содержит `task`, `sprint`, `slug`, `tier`, `change`, `role`
  (обязателен для `ready`), `skills` (необязательно), `owns`, `human_gates`.
- Worker пишет `report.md`, `handoff.md`, `evidence/` и временный
  `question.md` как сигнал; не делает commit/push/PR/merge. Рантайм
  переносит вопрос в `.scrum/questions/NN.md` и сохраняет ссылку в board и
  событиях.
- Reviewer пишет строгий YAML frontmatter: `task`, `verdict`, `pr`,
  `round`, `reviewer`, `blocking`; `pr: null` до создания PR.
- T2 требует security-reviewer и файл `-security-r<n>.md` с APPROVE.
- Вопрос — `.scrum/questions/NN.md` и `crew-loop answer`; human gate —
  `.scrum/approvals/<task>.json` и `crew-loop approve`.

## 4. Артефакты и владельцы

| Артефакт | Путь | Владелец |
|---|---|---|
| Правила проекта | `AGENTS.md` | владелец/Architect |
| Карта входа | `.scrum/README.md` | планировщик до run; `crew-loop` во время run; SM после run |
| Состояние | `.scrum/state.json`, `board.json`, `events.jsonl`, `budget.json` | `crew-loop` во время run; state/board до run — планировщик |
| Файл спринта | `.scrum/sprints/NN/sprint.md` | SM |
| Brief задачи | `.scrum/sprints/NN/tasks/<id>/brief.md` | планировщик |
| Report / handoff / evidence | `.scrum/sprints/NN/tasks/<id>/` | worker |
| Task review | `.scrum/reviews/NN-<task>-r<n>.md` | reviewer |
| Security review | `.scrum/reviews/NN-<task>-security-r<n>.md` | security-reviewer |
| Обзор спринта | `.scrum/sprints/NN/review.md` | SM/PO |
| Поведение | `openspec/specs/`, `openspec/changes/` | PO/Architect/QA |
| Архив ручного режима | `.opencode/skills/scrum-crew/legacy/0.7.0/` | не читать |

## 5. Гейты

| Гейт | Что проверяется |
|---|---|
| Init | Goal, сценарий, метрика, non-goals; `verify`; preview; `crew-loop validate` |
| Planning | DoR, change/`No spec change`, Tier, brief frontmatter с `role`, board `ready`, `openspec validate --strict`, preflight (`owns:`/protectedPaths, поля контракта/residual PBI, потребители shared, time-dependent тесты), `crew-loop --dry-run` |
| Build | `crew-loop`: owns, protected, артефакты, публичные правила/санитизация, размер по `gates.sizePolicy`, RED-evidence, verify, review APPROVE, T2 security, checks (`ci_pending`/`ci_red`) |
| Review | Done на preview, ATDD, drift, trace синхронизирован из board/events/reviews, ACCEPT/REJECT; офис без run показывает planning/READY |
| Close | `crew-loop close --sprint N --dry-run`: done-задачи, `task_done` = board, review/APPROVE (+ security для T2), residual PBI для `[ ]` в `tasks.md`, живые ссылки, trace; затем `verify`, `openspec validate --all --strict`, archive, README → `CLOSED/done` |

Гейт — команда + exit code + evidence. «Зелёно» без вывода не принимается.

## 6. Свежесть

- `status: plan|active|done|superseded`, `updated`, `owner`, `sprint`,
  `task`, `change`, `links` — в шапке артефакта.
- `plan` → `active` переводит PR реализации; `done` — после merge/verify.
- PR задачи: правка host-файла или `No doc change: <причина>`.
- Один факт — один файл; карта, sprint и review ссылаются, не копируют.
- `crew-loop validate` проверяет свежесть карты и ссылки.

## 7. Что не читать

- `events.jsonl` как нарратив — только `tail`/`grep` по событию.
- `legacy/` — архив ручного режима до v0.8.0.
- Весь репозиторий, чужие task-папки, старые спринты.
- `/tmp`, чат и логи сессий как источник истины.
- Копии метрик, размеров и API — читай источник.

## Куда дальше

- Контекст — `../.opencode/skills/scrum-crew/references/context.md`
- Цикл и церемонии — `../.opencode/skills/scrum-crew/references/cycle.md`
- OpenSpec — `../.opencode/skills/scrum-crew/references/openspec.md`
- Аудит — `../.opencode/skills/scrum-crew/references/audit.md`
- Рантайм — `runtime/README.md`, `runtime/ARCHITECTURE.md`,
  `runtime/CONTRACTS.md`, `runtime/OPERATIONS.md`
- Шаблоны — `../.opencode/skills/scrum-crew/assets/sprint.md`,
  `brief.md`, `review.md`, `review-task.md`
