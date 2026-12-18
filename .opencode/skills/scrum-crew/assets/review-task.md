---
task: "<id>"
verdict: APPROVE
pr: null
round: 1
reviewer: "scrum-reviewer"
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
- `verdict` — `APPROVE` или `REQUEST_CHANGES`.
- `APPROVE` требует `blocking: []`.
- `REQUEST_CHANGES` требует 1–3 находки `P0–P2`; `P3` не блокирует.
- Неизвестные ключи frontmatter и невалидный YAML отклоняются рантаймом.

Пример `blocking`:

```yaml
blocking:
  - severity: P1
    file: apps/api/src/handler.ts:42
    finding: "Authz check missing for another user's order"
```

## Проверено

- AC и спека:
- RED-evidence и тесты:
- Ослабление тестов/CI:
- Authz, секреты, PII, ошибки, откат:
- A11y, состояния, perf-бюджет:
- Drift: старые имена, будущее как текущее, обещание теста = ссылка,
  `No doc change`.
- Trace: task → change → PR → review → evidence → status.

PO ACCEPT/REJECT и обзор спринта — отдельная церемония в
`.scrum/sprints/NN/review.md` по шаблону `assets/review.md`.
