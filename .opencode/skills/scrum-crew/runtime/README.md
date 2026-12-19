# crew-loop runtime

Детерминированный контрольный цикл для `scrum-crew`. Запуск без сборки:

```bash
node .opencode/skills/scrum-crew/runtime/src/cli.ts --help
```

Локальный офис и хронология команды (только чтение `.scrum`, слушает
`127.0.0.1`):

```bash
node .opencode/skills/scrum-crew/runtime/src/cli.ts ui --no-open
```

Полная документация — `docs/runtime/` в репозитории `seshmonke/scrum-crew`.
Тесты — `node --test test/` в этом каталоге; typecheck — `npm install` и
`npm run typecheck`. Статика интерфейса лежит в `ui/` и не требует сборки.

Runtime-зависимостей нет. Для работы нужен Node.js 26+.
