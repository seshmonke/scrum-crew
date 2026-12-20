# Refactoring review contour v0.13

Кампания `v0.12.0 → v0.13.0`: exact-head trace, scoped re-review, исправление
учёта usage возобновляемых сессий, телеметрия ревью и высокосигнальные
промпты/роли.

## Поколение 1 — измерения и исправления

- Usage считается как дельта по базе `sessionId` в `run.json.usage.sessions`.
- Review frontmatter, merge и `close` проверяют полный `head`.

## Поколение 2 — сужение повторного ревью

- `review.rereviewScope: "delta"` по умолчанию и
  `fullRereviewThresholdLines: 600`.
- Прошлые находки, `previousHead` и статистика delta попадают в prompt и
  события; security-review работает по своим прошлым находкам.

## Поколение 3 — телеметрия и роли

- `review_verdict` содержит severity P0–P3, scope, длительность и usage;
  добавлена команда `crew-loop metrics --sprint N [--json]`.
- Обновлены промпты, карточки ревьюеров, `git-quality.md` и `DECISIONS.md`
  (R32–R36). `VERSION` — `0.13.0`.
