# crew-loop runtime

Детерминированный контрольный цикл для `scrum-crew`. Запуск без сборки:

```bash
node .opencode/skills/scrum-crew/runtime/src/cli.ts --help
node .opencode/skills/scrum-crew/runtime/src/cli.ts validate
node .opencode/skills/scrum-crew/runtime/src/cli.ts close --sprint N --dry-run
node .opencode/skills/scrum-crew/runtime/src/cli.ts check-upgrade
```

Локальный офис и хронология команды (только чтение `.scrum`, слушает
`127.0.0.1`; без run показывает planning/READY):

```bash
node .opencode/skills/scrum-crew/runtime/src/cli.ts ui --no-open
```

Публичные правила и санитизация — `runtime/src/public-rules.ts`; skill-скрипт
`../scripts/check-public.mjs` использует тот же модуль.

Полная документация — `docs/runtime/` в репозитории `seshmonke/scrum-crew`.
Тесты — `node --test test/` в этом каталоге; typecheck — `npm install` и
`npm run typecheck`. Статика интерфейса лежит в `ui/` и не требует сборки.

Runtime-зависимостей нет. Для работы нужен Node.js 26+.
