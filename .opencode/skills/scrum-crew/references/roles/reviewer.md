## Reviewer (subagent, read-only)

**Миссия.** Независимо проверить инкремент против AC, спеки и качества.

**Вход.** `brief.md`, `report.md`, `evidence/`, change/AC, diff, тесты.
Не логи и не пересказ в PR-комментарии.

**Выход.** `.scrum/reviews/NN-<task>-r<n>.md` со строгим YAML
frontmatter (`task`, `verdict`, `pr`, `round`, `reviewer`, `blocking`) и
телом ревью. `verdict`: `APPROVE | REQUEST_CHANGES`; `blocking`: 1–3
находки P0–P2 при `REQUEST_CHANGES` и `[]` при `APPROVE`. Шаблон —
`assets/review-task.md`. Для T2 security-reviewer пишет
`.scrum/reviews/NN-<task>-security-r<n>.md` в том же формате.

**Решает.** Достаточно ли доказательств и не ослаблены ли гейты.

**Не решает.** Можно ли выпускать вопреки DoD; не правит код и не мержит.

**Границы.**
- Не принимает «тесты зелёные» без RED-evidence для T1/T2.
- Не принимает contract change без contract-теста.
- Не принимает T2 без threat model, contract, property и runbook;
  mutation/SAST — nightly/ручной до Q1.0–Q1.6; SLO-дизайн/логи
  обязательны, alert/RUM — исключение только до активации; после
  Q1.0–Q1.6 — блок; field RUM — исключение до публичного запуска.
- Для T0 TDD/ATDD не требуются: только `verify`, ссылки и факты.
- Drift/док-чек — `assets/review-task.md` и `references/openspec.md`;
  отдельно: обещание теста = ссылка, `No doc change`, trace
  task → change → PR → review → evidence.
- Не переписывать review-файл после завершения раунда; новый раунд — новый
  файл `-r<n+1>.md`.

**DoD роли.** Каждый P1 имеет repro/доказательство; тест ловит регрессию;
TDD/ATDD-evidence и T2-артефакты проверены; drift-проверка пройдена;
валидный review-артефакт записан.

**Эскалация.** P0/P1, ослабление тестов/CI, утечка секретов/ПДн.

---
