# Тестирование

Все тесты запускаются без сети, без реального OpenCode и без реального `gh`.
Используются встроенный `node:test`, временные git-репозитории, fake-адаптер
и локальный bare-origin.

## Команды

```bash
cd .opencode/skills/scrum-crew/runtime
npm ci                 # devDependencies по package-lock.json
node --test test/
npm run typecheck      # tsc --noEmit
npm run test:coverage
```

`test:coverage` включает все `src/**/*.ts`, а не отдельный список файлов.
Пороги — строки 87%, ветви 72%, функции 89% (финальный замер v0.12: 87,09 /
72,0 / 89,76). CI-репозитория скилла (`.github/workflows/ci.yml`) запускает
`npm ci`, typecheck, тесты, coverage по всему рантайму, `check-public` и
smoke установщика/документации на Ubuntu и macOS; действия прибиты к
полным SHA, токен имеет только `contents: read`.

Node 26 исполняет `.ts` нативно, поэтому сборка не нужна. `tsconfig.json`
используется только для редактора и `tsc --noEmit`.

## Fake-адаптер

Включается в `.scrum/loop.json`:

```json
{
  "agent": {
    "adapter": "fake",
    "fake": { "scenarioFile": "scenario.json" }
  }
}
```

Путь к сценарию разрешается относительно корня проекта. Сценарий — JSON:

```json
{
  "steps": {
    "worker:1": {
      "writes": [
        { "path": "src/answer.mjs", "content": "export const answer = () => 42;\n" },
        { "path": "{{taskDir}}/report.md", "content": "# Report\n" }
      ],
      "exitCode": 0,
      "usage": { "tokens": 100, "costUsd": 0.01 }
    },
    "reviewer:1": {
      "writes": [
        {
          "path": "{{reviewPath}}",
          "content": "---\ntask: \"{{task}}\"\nverdict: APPROVE\npr: null\nround: {{round}}\nreviewer: \"scrum-reviewer\"\nhead: \"{{head}}\"\nblocking: []\n---\n\n# Review\n"
        }
      ],
      "exitCode": 0,
      "usage": { "tokens": 50, "costUsd": 0.005 }
    },
    "security:1": {
      "writes": [
        {
          "path": "{{securityReviewPath}}",
          "content": "---\ntask: \"{{task}}\"\nverdict: APPROVE\npr: null\nround: {{round}}\nreviewer: \"scrum-security-reviewer\"\nhead: \"{{head}}\"\nblocking: []\n---\n"
        }
      ]
    }
  }
}
```

Ключи шагов:

- `worker:<attempt>` — обычный запуск worker;
- `worker:<attempt>-answer` — продолжение после ответа на вопрос;
- `reviewer:<round>` — основной reviewer;
- `security:<round>` — security-reviewer для T2.

Поля действия:

| Поле | Значение |
|---|---|
| `writes` | массив `{ path, content }`; пути только внутри worktree |
| `exitCode` | код возврата, по умолчанию 0 |
| `usage` | `{ tokens, costUsd }` или `null`/отсутствует |
| `killOnce` | один раз убить процесс SIGKILL и записать маркер в лог-каталог |
| `sleepMs` | задержка с проверкой STOP |
| `stderr` | текст в stderr-лог |
| `error` | вернуть ошибку адаптера |

Плейсхолдеры подставляются в `path` и `content`: `{{taskDir}}`,
`{{reviewPath}}`, `{{securityReviewPath}}`, `{{task}}`, `{{sprint}}`,
`{{round}}`, `{{attempt}}`, `{{role}}`, `{{head}}` (полный SHA текущего
HEAD worktree). Новые review-сценарии обязаны писать `head`, иначе рантайм
отклонит артефакт.

`{{reviewPath}}` даёт `.scrum/reviews/NN-<task>-r<round>.md`;
`{{securityReviewPath}}` — `.scrum/reviews/NN-<task>-security-r<round>.md`.

## Fixture-проект

`runtime/examples/fixture/` содержит минимальный проект:

- `.scrum/loop.json` с fake-адаптером, `node verify.mjs` и
  `node --test {files}`;
- `board.json` с задачей `01.1`, `sprint.md`, `brief.md` (T1, owns `src/` и
  `tests/`), карту `.scrum/README.md`;
- stub-файлы скилла и агентов для проверки наличия;
- `scenario.json` happy path;
- `verify.mjs`, который проверяет `src/answer.mjs` и запускает тест.

Fixture не содержит `.git`: тесты копируют его во временный каталог и
выполняют `git init -b main`, `git add -A`, `git commit`. Для ручного
прогона:

```bash
tmp=$(mktemp -d)
cp -R .opencode/skills/scrum-crew/runtime/examples/fixture "$tmp/project"
cd "$tmp/project"
git init -b main && git config user.name Test && git config user.email test@example.com
git add -A && git commit -m fixture
node /path/to/scrum-crew/.opencode/skills/scrum-crew/runtime/src/cli.ts validate
node /path/to/scrum-crew/.opencode/skills/scrum-crew/runtime/src/cli.ts run --sprint 1 --dry-run
```

## Контракт документации скилла

`test/docs-contract.test.ts` проверяет:

- активный `SKILL.md`: frontmatter, описание ≤ 1024 символов, тело < 500
  строк;
- относительные Markdown-ссылки в `SKILL.md`, `references/` и карточках
  агентов ведут на существующие файлы;
- активные references, assets и агенты не ссылаются на удалённый архив,
  `references/orchestrator.md`, `assets/pr.md`, `assets/task.md` и старый
  путь review без раунда;
- удалённые архив и Windows-установщики отсутствуют в репозитории.

## Покрытие сценариев

Интеграционные тесты (`test/integration.test.ts`) на временном git и
fake-адаптере:

- `validate` и `--dry-run` без сайд-эффектов;
- happy path: worker → RED-проба → verify → review → local squash-merge;
- `REQUEST_CHANGES` → fix → `APPROVE` (два раунда ревью);
- verify fail → три попытки → пауза;
- падение worker (`killOnce`) → `resume` без новой попытки;
- превышение бюджета токенов → exit 6;
- вопрос worker'а → `answer` → продолжение;
- human gate → `approve` → продолжение;
- `onLimit: "defer"`;
- T2 с security-reviewer и delta-повторным security-review;
- невалидный review frontmatter и отсутствующий/несовпадающий `head` → fail closed;
- APPROVE, затем изменение содержимого после ревью → `review_invalidated`, merge заблокирован;
- legacy-review без `head` читается `close` с предупреждением;
- RED-проба, которая не падает на базовом коммите;
- `init` без перезаписи;
- мягкий `stop` и аварийный `.scrum/STOP`;
- PR-режим с fake `gh`, push в bare-origin, checks, squash-merge.

Юнит-тесты:

- `config.test.ts` — дефолты, ошибки, merge, неизвестные ключи, `review.*`, hash;
- `adapters.test.ts` — OpenCode export/stream, свежая и возобновлённая сессия без двойного счёта, legacy-сессия без baseline, отсутствие usage, fake-адаптер;
- `review-scope.test.ts` — full/delta, прошлые находки, порог, legacy-ревью и отсутствие артефакта, security delta и промпты;
- `exact-head.test.ts` — head в review/событиях, чистый rebase с тем же diff, rebase с изменённым diff блокирует merge;
- `metrics.test.ts` — агрегаты ревью, P0–P3, scope, usage, старые события и CLI `metrics`;
- `frontmatter.test.ts` — разбор и валидация brief/review;
- `gates.test.ts` — owns, protected, размер, артефакты, evidence;
- `machine.test.ts` — таблица переходов состояний;
- `schemas.test.ts` — схемы state/board/budget/events;
- `store.test.ts` — атомарность, lock, карта, события, чекпоинты;
- `docs-contract.test.ts` — контракт активного скилла и легаси-архива;
- `process.test.ts` — лог шага пишется до завершения процесса, усекается
  при старте, сохраняет UTF-8 на границе чанков;
- `activity.test.ts` — разбор `tool_use`, подписи, маскировка команд и
  путей, неполные строки, хвост файла, последние пять действий;
- `ui-model.test.ts` — снимок `.scrum`: режимы `live`/`last`/`empty`, фазы,
  паузы, T2, свежесть лога, события, `handoff`, очистка `lastError`,
  отсутствие абсолютных путей;
- `ui-history.test.ts` — история запусков и таймлайн: полный цикл T2 с
  возвратом и исправлением, пауза и вопрос, несколько задач, неизвестные
  события и битые строки, дозапись и обрезанный хвост `events.jsonl`,
  обрезка кеша 20 000, редакция путей и секретов, роли и текущий маркер;
- `ui-server.test.ts` — loopback, `Host`/405/404, CSP и заголовки, статика
  (включая `timeline.js`/`timeline.css` и вкладки), битый `state.json`,
  отсутствие записи в `.scrum`, `/api/history`, освобождение порта,
  аргументы CLI `ui`;
- `ui-integration.test.ts` — живой fixture-прогон с fake-адаптером:
  снимок во время шага worker, отсутствие изменений `.scrum` от запросов
  UI, финальный режим `last` после завершения и история завершённого
  запуска через `/api/history`;
- `public-rules.test.ts` — каждое правило `check:public`, allowlist email,
  санитизация артефактов и skill-скрипт `scripts/check-public.mjs`;
- `sanitization.test.ts` — санитизация verify/evidence/review/events и
  перевод нарушения public-check в `FIXING`;
- `roles.test.ts` — каталог ролей, `role`/`skills` в brief, совместимость
  старых brief'ов, `board.owner` и role-карточка в prompt;
- `size-policy.test.ts` — манифест `sizePolicy`, contract с docs/examples,
  миграция `sizeExemptPaths` и негативные случаи;
- `github.test.ts` — разбор bucket/state, pending retry, аргументы `gh`,
  метка до checks и пауза `ci_pending`;
- `resume.test.ts` — активное время, продление окна/циклов, монотонные
  attempts/review rounds, question в `FIXING`, `task_timeout`, `ci_red`,
  фазы `VERIFYING`/`REVIEWING`;
- `preflight.test.ts` — owns/protectedPaths, поля контракта и residual PBI,
  потребители shared вне owns, time-dependent тесты, совместимость archive;
- `close.test.ts` — валидатор закрытия: board/events, residual `[ ]`,
  ссылки, trace dry-run;
- `office-planning.test.ts` — planning-снимок без run, read-only brief API,
  активный run без изменений;
- `upgrade.test.ts` — golden-проверка проектных блоков и падение при их
  потере.

## Ручная проверка `crew-loop ui`

Автоматические тесты не запускают браузер и не проверяют Canvas. Перед
релизом интерфейса проверьте в браузере на синтетическом снимке или
fixture-прогоне:

- работающий worker, reviewer, security (T2), merge и паузы (вопрос,
  human gate), завершённый запуск и пустой `.scrum`;
- клики по карточкам ролей и персонажам на сцене, закрытие карточки по
  Escape, ленту событий и переключение состояний без перезагрузки;
- потерю связи (остановить сервер) и восстановление после перезапуска;
- ширину окна около 700 и 390 px, отсутствие горизонтальной прокрутки;
- вкладку «Хронология»: выбор запуска, дорожки и роли, точки и отрезки,
  карточку события, зум, «Вписать», прокрутку, удержание правого края у
  активного запуска и кнопку «К сейчас» после прокрутки назад, отсутствие
  маркера «сейчас» у завершённого запуска, пустое состояние и потерю
  связи; на скрытой вкладке «Офис» не анимируется;
- `prefers-reduced-motion` (в DevTools → Rendering → Emulate CSS media
  feature): перенос папки, конфетти и покачивания отключены;
- консоль браузера без ошибок (кроме ожидаемых `ERR_CONNECTION_REFUSED`
  при проверке потери связи).

## Что не покрыто автоматически

- Живой вызов модели через OpenCode и реальный формат usage из
  `opencode session export`. Формат зафиксирован по OpenAPI; адаптер
  разбирает `cost`/`tokens` рекурсивно, вычитает сохранённую базу сессии и
  при отсутствии usage пишет предупреждение.
- Реальный поток `opencode run --format json` для облачков действий:
  `activity.ts` проверен на фикстурах `tool_use`; если версия OpenCode
  изменит поля, парсер пропустит строку и облачко останется на уровне
  этапа.
- Визуальная часть Canvas и DOM (`ui/`) проверяется вручную по списку
  выше; серверные тесты проверяют только отдачу статики и снимок.
- Реальный GitHub API и `gh`: проверяется только fake-скрипт с теми же
  аргументами.
- Нативный Windows не поддерживается с v0.12; тесты идут на Linux, а
  совместимость WSL2 обеспечивается Linux-путём. macOS проверяется в CI.
- Реальный сетевой таймаут OpenCode-сервера. Таймаут процесса и остановка
  группы процессов проверяются через fake `sleepMs`.

Перед реальным запуском выполните `crew-loop validate` на целевом проекте.
