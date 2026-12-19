# Локальная разработка MemBox

Выполняйте команды из корня клона. Для стартовой страницы нужны Git, Node.js 24.23.0 и npm 11.21.3. Для локальных сервисов также нужен запущенный Docker Engine с Compose v2 или Docker Desktop в режиме Linux-контейнеров. На Windows команды npm можно выполнять как `npm.cmd`, если PowerShell не разрешает запуск npm.ps1.

## Установка и первый запуск

1. Клонируйте репозиторий и перейдите в него:

   ```sh
   git clone https://github.com/orozaliev-mo/MemBox.git
   cd MemBox
   ```

2. Если используете nvm, выполните `nvm install 24.23.0` и `nvm use 24.23.0`. Сверьте `node --version` и `npm --version`. Файл .nvmrc задаёт версию для Unix nvm и CI.
3. Выполните `npm ci`. Корневой lock-файл общий для двух workspaces. Точные прямые версии записаны в трёх package.json. Переопределение effect для Prisma CLI фиксирует исправление GHSA-7589-6fvf-x4pw. После установки `postinstall` генерирует Prisma Client в `apps/api/src/db/generated/` без .env и Docker.
4. Запустите `npm run dev`. Откройте [страницу MemBox](http://127.0.0.1:5173). Надпись «Сервер доступен» появляется после ответа Express на запрос React через прокси Vite. Сервисный маршрут [GET /api/health](http://127.0.0.1:3000/api/health) отвечает `{"status":"ok"}` и проверяет только процесс API. Порты 5173 и 3000 должны быть свободны. Для изменения порта API задайте PORT в окружении терминала до запуска: PowerShell — `$env:PORT="3100"`, Unix — `PORT=3100 npm run dev`. Прокси подхватит тот же порт. Ctrl+C останавливает оба процесса. Для этой проверки переменные окружения и контейнеры не нужны.

## Локальный Graphify

Graphify помогает найти связи между файлами и функциями. Инструмент необязателен. Для установки нужен Python 3.11.5–3.14. Ниже используется Python 3.14 и отдельное окружение в игнорируемой папке `.graphify/`. Выполняйте команды из корня репозитория.

### Windows · PowerShell

```powershell
py -3.14 -m venv .graphify/venv
.\.graphify\venv\Scripts\python.exe -m pip install "graphifyy[sql]==0.9.131"
```

```powershell
$env:GRAPHIFY_VIZ_NODE_LIMIT = "0"
$env:GRAPHIFY_NO_TIPS = "1"
$env:PYTHONUTF8 = "1"
.\.graphify\venv\Scripts\graphify.exe update .
.\.graphify\venv\Scripts\graphify.exe query "createApp" --budget 400
```

### macOS · zsh или bash

```bash
python3.14 -m venv .graphify/venv
.graphify/venv/bin/python -m pip install 'graphifyy[sql]==0.9.131'
```

```bash
GRAPHIFY_VIZ_NODE_LIMIT=0 GRAPHIFY_NO_TIPS=1 .graphify/venv/bin/graphify update .
.graphify/venv/bin/graphify query "createApp" --budget 400
```

Первый `update .` строит граф, повторный разбирает только изменившиеся файлы. Повторяйте команду обновления после смены ветки или правок кода перед запросом к графу. В версии 0.9.131 переменная `GRAPHIFY_VIZ_NODE_LIMIT=0` отключает HTML для команды `update`. Само обновление использует AST и обходится без ключей API, MCP и LLM.

Краткие сведения можно взять из нужного раздела `graphify-out/GRAPH_REPORT.md`. Подтверждайте связи по исходникам. Миграции SQL анализируются, `schema.prisma` нужно читать напрямую. `.graphifyignore` исключает секреты, медиа, кэши и сгенерированные файлы. Окружение и артефакты из `.graphify/` и `graphify-out/` остаются локальными.

## PostgreSQL и приватное хранилище

1. Скопируйте .env.example в .env: PowerShell — `Copy-Item .env.example .env`, Unix — `cp .env.example .env`.
2. Задайте два собственных случайных значения для POSTGRES_PASSWORD и S3_SECRET_KEY. Их можно получить двумя отдельными вызовами `node -p "require('node:crypto').randomBytes(32).toString('hex')"`. В DATABASE_URL и TEST_DATABASE_URL замените REPLACE_WITH_POSTGRES_PASSWORD на значение POSTGRES_PASSWORD. Не записывайте полученные значения в Git. Ключи используются локальным S3-сервисом SeaweedFS.
3. Проверьте `docker compose version` и `docker info`, затем выполните `npm run infra:up`. Compose поднимает PostgreSQL и SeaweedFS с именованными томами и ожидает их готовности. SeaweedFS создаёт приватную корзину при запуске. Для повторного запуска используется та же корзина. Хостовые порты 5432 и 9000 привязаны к loopback.
4. Для проверки выполните `docker compose exec postgres psql -U membox -d membox -c "SELECT 1"`. Запрос без подписи к [корзине по умолчанию](http://127.0.0.1:9000/membox-images/) должен вернуть 403. `npm run infra:down` останавливает окружение и сохраняет тома. PostgreSQL использует пароль первоначальной инициализации тома.
5. Схема и миграции принадлежат [workspace API](../apps/api/prisma/README.md), эталон данных — [модель БД](DATABASE.md). После `npm run infra:up` выполните `npm run db:migrate`, чтобы применить миграции к рабочей локальной базе. `npm run db:seed:catalog` добавляет тестовую категорию, повтор не создаёт дубликатов.
6. Тесты БД используют отдельную базу `membox_test` в том же контейнере. `npm run db:test:setup` идемпотентно создаёт и отмечает её, затем после проверки ограждения применяет миграции. `npm run db:test:seed:catalog` заполняет её справочник, `npm run db:test:seed` добавляет полный набор искусственных данных с аккаунтами, мемами, лентой и жалобами, `npm run test:db` запускает тесты `*.db-spec.ts`. Команды одинаковы в PowerShell и Unix и требуют запущенной инфраструктуры. Подробности и правила ограждения — в [инструкции workspace API](../apps/api/prisma/README.md#тестовая-бд).

### Проверка изображений и SeaweedFS

Обычные тесты `npm test -- apps/api/test/media` создают изображения в памяти. Для интеграции заполните `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `S3_REGION` и `S3_ENDPOINT` в корневом `.env` по примеру выше. Из корня выполните `npm run infra:up`, затем `npm run test:s3`. На Windows можно использовать `npm.cmd`.

Тест разрешает только `http://127.0.0.1:9000`. Использует отдельную корзину `membox-test-<UUID>` на запуск, проверяет подписанные операции, MIME и байты, ожидает 403 для анонимных GET, PUT и DELETE. После проверки удаляет объект и временную корзину. Для этого нужны права создания и удаления корзины локального Compose. Рабочая корзина в тесте не используется.

### Аккаунты и сессии

Команды API `dev` и `start` читают корневой .env при наличии. Подключение к PostgreSQL создаётся при первом обращении к данным. После применения миграций откройте `/api/session` через локальный сервер. Первый ответ содержит `authenticated: false`, срок и CSRF-токен. Повторный GET с той же cookie сохраняет срок. Используйте искусственные данные и исключайте токены из снимков и журналов.

Для `npm run test:db` задайте отдельный TEST_DATABASE_URL с именем `membox_test`. Тесты аккаунтов создают и удаляют собственную временную отмеченную базу. Модульные тесты, `/api/health` и `npm run check` работают без PostgreSQL. Playwright требует базу (раздел «E2E»). В production для cookie требуется HTTPS. При выборе хостинга проверьте адрес клиента за доверенным прокси и число процессов API для лимитов входа.

### Демонстрация на фикстурах (dev:fixtures)

`npm run dev:fixtures --workspace @membox/web` запускает SPA без API и базы: клиент отвечает [фикстурами](../apps/web/src/api/fixtures/) по схемам OpenAPI. В production-сборку фикстуры не попадают.

Ограничение (MB-207, ADR-015): в режиме фикстур очередь модерации `/moderation` отвечает без проверки сессии, как модератору, поэтому её видно и гостю. Ссылка «Модерация» на `/profile` появляется только у модератора, а вход фикстур возвращает обычного участника, так что панель открывается по прямому адресу. В настоящем API гость получает 401, участник — 403: роль проверяет сервер.

## Сборка и проверки

| Команда | Что проверить |
|---|---|
| `npm run typecheck` | Строгая типизация двух приложений, тестов и конфигурации |
| `npm run lint` / `npm run format` | Правила ESLint и проверка форматирования Prettier |
| `npm test` | Компонент React через Testing Library и настоящий HTTP-ответ тестового Express-процесса |
| `npm run test:db` | После `npm run infra:up`: ограждение и изоляция `membox_test`, миграция на пустой БД, сверка каталога со словарём, ограничения и гонки регистрации прямым SQL, Prisma Client, справочник, полный набор данных и запросы модели. HTTP-сценарии публикаций создают и удаляют временную корзину SeaweedFS, поэтому нужны переменные S3 из .env |
| `npm run build` | Vite собирает SPA в apps/web/dist, TypeScript — сервер в apps/api/dist |
| `npm start` | Express отдаёт сборку и API на [одном адресе](http://127.0.0.1:3000) |
| `npm run check` | Типы, линтер, формат, модульные тесты и сборка подряд |
| `npx playwright install chromium` | Однократная установка браузера для E2E; на чистом Linux можно использовать `--with-deps chromium` |
| `npm run test:e2e` | После сборки и подготовки базы (раздел «E2E»): Playwright запускает Express из сборки на порту 4180 для проверки страниц и из исходников через `npm run dev --workspace @membox/api` на порту 4181 для проверки `/api/health`. Оба процесса получают DATABASE_URL из окружения. По завершении оба процесса останавливаются. |

### E2E

Страницы работают с сессией и аккаунтами, поэтому E2E нужна отдельная мигрированная база `membox_e2e_test` в том же контейнере (ADR-007). Она не совпадает ни с `membox_test` тестов БД, ни с рабочей `membox`. Без DATABASE_URL с именем базы на `_test` Playwright останавливается с ошибкой. Сценарий аккаунтов на каждый прогон регистрирует один новый аккаунт и выполняет два входа. Лимит API — 10 регистраций с IP за 15 минут на процесс, поэтому за 15 минут можно сделать не больше 10 прогонов без перезапуска.

Unix, из корня клона, после `npm run infra:up` и с DATABASE_URL рабочей базы из .env:

```sh
npm run build
TEST_DATABASE_URL="postgresql://membox:<пароль>@127.0.0.1:5432/membox_e2e_test" npm run db:test:setup
TEST_DATABASE_URL="postgresql://membox:<пароль>@127.0.0.1:5432/membox_e2e_test" npm run db:test:seed
DATABASE_URL="postgresql://membox:<пароль>@127.0.0.1:5432/membox_e2e_test" npm run test:e2e
```

В PowerShell задайте переменные через `$env:TEST_DATABASE_URL="…"` и `$env:DATABASE_URL="…"` перед теми же командами, а после прогона верните `$env:DATABASE_URL` к рабочей базе. `db:test:setup` идемпотентна: создаёт и отмечает базу, проверяет ограждение и применяет миграции. Аккаунты прошлых прогонов остаются в базе, каждому прогону это не мешает.

Для ленты нужен набор MB-405 с 12 видимыми мемами. Выполняйте `db:test:seed` после подготовки базы, до переключения DATABASE_URL на E2E. Повтор не добавит дублей. Не добавляйте в эту базу свои публикации. Playwright обращается к настоящим API ленты и просмотров. Изображения тестовые, поскольку набор содержит только метаданные. Отдельные сценарии управляют задержкой, потерей ответа и высотой карточек.

При наличии Google Chrome можно запустить E2E с переменной PLAYWRIGHT_CHANNEL=chrome: в PowerShell задайте `$env:PLAYWRIGHT_CHANNEL="chrome"`, в Unix — `PLAYWRIGHT_CHANNEL=chrome npm run test:e2e`.

Workflow [MemBox PR](../.github/workflows/check.yml) запускает проверки на pull_request с правом чтения, использует временные локальные сервисы на runner и не публикует сборку. Ручной запуск не требует платных сервисов или AI-агентов. Решения по рабочей среде основаны на [npm workspaces](https://docs.npmjs.com/cli/v11/using-npm/workspaces), [требованиях Vite](https://vite.dev/guide/) и [требованиях Prisma](https://www.prisma.io/docs/orm/reference/system-requirements).
