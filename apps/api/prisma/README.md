# Prisma и тестовая БД

Конфигурация в корне проекта указывает на `apps/api/prisma/schema.prisma` и каталог `migrations` рядом с ним. Источником подключения служит DATABASE_URL. [prisma.config.ts](../../../prisma.config.ts) читает корневой .env, но уже заданная переменная окружения имеет приоритет. Ответственный за БД добавит схему по [утверждённой модели](../../../docs/DATABASE.md), затем первую миграцию и генерацию клиента в MB-402. До этого запуск страницы, проверка процесса и `npm test` работают без Prisma Client и Docker.

## Тестовая БД

Решение описано в [ADR-007](../../../docs/DECISIONS.md#adr-007-отдельная-тестовая-бд-и-ограждение-тестов). Тесты используют отдельную базу `membox_test` в контейнере PostgreSQL из compose.yaml. Адрес задаётся переменной TEST_DATABASE_URL в корневом .env по образцу [.env.example](../../../.env.example).

Команды выполняются из корня клона и одинаковы в PowerShell и Unix. Если PowerShell блокирует npm.ps1, используйте `npm.cmd`.

| Команда                 | Действие                                                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `npm run infra:up`      | Запускает PostgreSQL и SeaweedFS                                                                                       |
| `npm run db:test:setup` | Создаёт базу из TEST_DATABASE_URL, если её нет, отмечает её и проверяет ограждение. Повторный запуск ничего не меняет. |
| `npm run test:db`       | Запускает тесты `apps/api/test/db/**/*.db-spec.ts`. Перед тестами автоматически выполняет ту же подготовку.            |

Тесты создают и удаляют временные базы со случайными именами через подключение DATABASE_URL на том же локальном сервере; содержимое рабочей базы не затрагивается.

`npm test` и `npm run check` не включают `*.db-spec.ts`. Конфигурация тестов БД находится в [apps/api/test/db/vitest.config.ts](../test/db/vitest.config.ts).

### Ограждение рабочей БД

Тесты не стартуют, если хотя бы одно условие нарушено:

1. Заданы DATABASE_URL и TEST_DATABASE_URL со схемой `postgresql://`.
2. Имя тестовой базы состоит из `a-z`, `0-9`, `_`, оканчивается на `_test` и отличается от имени рабочей базы.
3. TEST_DATABASE_URL указывает на `127.0.0.1`, `localhost` или `[::1]`.
4. Подключение по TEST_DATABASE_URL возвращает ожидаемое `current_database()`, и база несёт отметку `membox-test-database` в `COMMENT ON DATABASE`.
5. Подключение по DATABASE_URL ведёт в базу с другим именем и без этой отметки.

Пункты 4 и 5 проверяются запросом через Prisma CLI к фактическому подключению. Поэтому адрес, который выглядит иначе, но ведёт в рабочую базу, будет отклонён. Отметку ставит только `db:test:setup`, предварительно убедившись, что рабочее подключение ведёт в другую базу. Автоматическое создание работает, если обе переменные указывают на один адрес сервера. Иначе базу нужно создать вручную.

### Выполнение SQL без Prisma Client

До MB-402 Prisma Client нет. Тестовые помощники вызывают `prisma db execute --stdin` и передают адрес дочернему процессу через DATABASE_URL. Команда возвращает только успех или ошибку, поэтому проверки оформлены как SQL-блоки `DO`, которые вызывают исключение при нарушении условия. Тесты различают ошибки подключения по кодам Prisma: P1000 — аутентификация, P1001 — сервер недоступен, P1003 — базы нет, P1013 — неверная строка подключения.

Пароль в выводе маскируется в сыром и декодированном виде. Одиночный `%` в пароле не ломает маскировку. По проверке на Prisma 7.10.1, при P1000, P1001, P1003 и P1013 CLI не печатает ни пароль, ни URL. Поэтому тест маскировки намеренно выводит пароль через текст исключения PostgreSQL и проверяет, что `runPrismaSql` его заменил. Тест доказывает работу маскировки, а не то, что Prisma никогда не печатает пароль в других ошибках.

Идемпотентность подготовки не зависит от кодов ошибок Prisma. Сначала блок `DO` через подключение DATABASE_URL ищет базу в `pg_database` и при её отсутствии вызывает исключение с маркером `MEMBOX_DB_MISSING`. Только тогда отдельным вызовом выполняется единственный оператор `CREATE DATABASE`: в PostgreSQL 17 у него нет `IF NOT EXISTS`, и его нельзя выполнить внутри блока транзакции, в том числе в `DO` или вместе с другими операторами одного запроса. Если создание не удалось, повторная проверка по `pg_database` отличает базу, созданную параллельным запуском, от настоящей ошибки.

Источники: [db execute в Prisma 7](https://www.prisma.io/docs/orm/reference/prisma-cli-reference#db-execute), [изменения db execute в Prisma 7](https://www.prisma.io/docs/orm/more/upgrade-guides/upgrading-versions/upgrading-to-prisma-7), [коды ошибок Prisma 7](https://www.prisma.io/docs/orm/v7/reference/error-reference), [CREATE DATABASE](https://www.postgresql.org/docs/17/sql-createdatabase.html), [несколько операторов в одном запросе](https://www.postgresql.org/docs/17/protocol-flow.html#PROTOCOL-FLOW-MULTI-STATEMENT), [DO](https://www.postgresql.org/docs/17/sql-do.html), [pg_database](https://www.postgresql.org/docs/17/catalog-pg-database.html), [COMMENT](https://www.postgresql.org/docs/17/sql-comment.html), [функции сведений о сеансе](https://www.postgresql.org/docs/17/functions-info.html), [globalSetup в Vitest](https://v4.vitest.dev/config/globalsetup).

### Неполадки

- `Не задана переменная TEST_DATABASE_URL` — добавьте строку из .env.example и подставьте пароль PostgreSQL.
- P1001 — инфраструктура не запущена: `npm run infra:up`.
- P1000 — пароль в URL не совпадает с паролем инициализации тома PostgreSQL.
- `MEMBOX_GUARD: база не отмечена как тестовая` — выполните `npm run db:test:setup`.
