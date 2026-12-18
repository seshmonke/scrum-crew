# crew-loop runtime

Детерминированный контрольный цикл для `scrum-crew`. Запуск без сборки:

```bash
node .opencode/skills/scrum-crew/runtime/src/cli.ts --help
```

Полная документация — `docs/runtime/` в репозитории `seshmonke/scrum-crew`.
Тесты — `node --test test/` в этом каталоге; typecheck — `npm install` и
`npm run typecheck`.

Runtime-зависимостей нет. Для работы нужен Node.js 26+.
