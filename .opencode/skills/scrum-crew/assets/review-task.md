---
task: "<id>"
verdict: APPROVE
pr: null
round: 1
reviewer: "scrum-reviewer"
head: "<40-символьный git SHA проверенного HEAD>"
blocking: []
---

# Task Review: <id>

> **Context:** `status: active` · `updated: YYYY-MM-DD` · `owner: reviewer` ·
> `sprint: NN` · `task: <id>` · `round: N` ·
> links: [brief](../sprints/NN/tasks/<id>/brief.md) ·
> [report](../sprints/NN/tasks/<id>/report.md) ·
> [evidence](../sprints/NN/tasks/<id>/evidence/)

Файл задачи: `.scrum/reviews/NN-<task>-r<n>.md`. Для T2
security-reviewer пишет `.scrum/reviews/NN-<task>-security-r<n>.md` с
`reviewer: "scrum-security-reviewer"`.

## Правила frontmatter

- `task` — id задачи; `round` — номер раунда ≥ 1; `reviewer` — id агента.
- `pr` — `null` до создания PR или номер PR, если он уже известен.
- `head` — полный 40-символьный SHA проверенного HEAD из prompt; нового
  ревью без `head` рантайм не принимает. Старые файлы без `head` читает
  только `close` с предупреждением.
- `verdict` — `APPROVE` или `REQUEST_CHANGES`.
- `APPROVE` требует `blocking: []`.
- `REQUEST_CHANGES` требует 1–3 находки `P0–P2`; `P3` не блокирует.
- Неизвестные ключи frontmatter и невалидный YAML отклоняются рантаймом.

Severity: `P0` — активная эксплуатация/утечка/потеря данных/сломанный прод;
`P1` — критическая ошибка корректности/денег/безопасности/деплоя; `P2` —
блокирующий пробел AC/спеки/тестов/безопасности/a11y; `P3` — неблокирующее
замечание. Стиль и формат — линтерам и `verify`, не в blocking.

Пример `blocking`:

```yaml
blocking:
  - severity: P1
    file: apps/api/src/handler.ts:42
    finding: "Authz check missing for another user's order"
```

## Перепроверено

- AC и спека:
- Прошлые находки и delta (для повторного ревью) или полный diff:
- RED-evidence, тесты и evidence (claims сверены с файлами):
- Ослабление тестов/CI:
- Authz, секреты, PII, ошибки, откат:
- A11y, состояния, perf-бюджет:
- Drift: старые имена, будущее как текущее, обещание теста = ссылка,
  `No doc change`.
- Trace: task → change → PR → review → evidence → status.

Tier-aware: T0 — ссылки/факты/`No spec change`/`verifyT0`; T1 — стандартный
чек-лист; T2 — дополнительно threat model, contract/property, runbook/rollback,
SLO/логи по DoD проекта.

PO ACCEPT/REJECT и обзор спринта — отдельная церемония в
`.scrum/sprints/NN/review.md` по шаблону `assets/review.md`.
