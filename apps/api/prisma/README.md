# Prisma и тестовая БД

Конфигурация в корне проекта указывает на [schema.prisma](schema.prisma) и каталог [migrations](migrations) рядом с ним. Источником подключения служит DATABASE_URL. [prisma.config.ts](../../../prisma.config.ts) читает корневой .env, но уже заданная переменная окружения имеет приоритет. Схема реализует все 17 таблиц: семь таблиц аккаунтов и каталога MB-402, четыре таблицы библиотеки MB-403 и шесть таблиц истории, ленты и жалоб MB-404 по [утверждённой модели](../../../docs/DATABASE.md) и [ADR-008](../../../docs/DECISIONS.md#adr-008-канонический-ключ-и-ограничения-базовой-схемы). `npm test`, `npm run check` и сборка по-прежнему работают без Docker и PostgreSQL.

## Команды

Команды выполняются из корня клона и одинаковы в PowerShell и Unix. Если PowerShell блокирует npm.ps1, используйте `npm.cmd`.

| Команда                        | Действие                                                                                                                                                                                                                                                       |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm ci`                       | Устанавливает зависимости и через `postinstall` выполняет `prisma generate`. Генерации не нужны .env, Docker и PostgreSQL.                                                                                                                                     |
| `npm run db:generate`          | Повторно генерирует Prisma Client в `apps/api/src/db/generated/` после изменения схемы. Каталог исключён из Git, ESLint и Prettier.                                                                                                                            |
| `npm run db:migrate`           | Применяет миграции к рабочей локальной БД из DATABASE_URL командой `prisma migrate deploy`. Не сбрасывает данные.                                                                                                                                              |
| `npm run db:seed:catalog`      | Добавляет в рабочую локальную БД тестовую категорию «Работа» с ID `00000000-0000-4000-8000-000000000001`. Повтор не создаёт дубликатов и не трогает другие категории. Если ID или имя заняты другой записью, команда завершается с кодом 1 и ничего не меняет. |
| `npm run db:test:setup`        | Создаёт и отмечает тестовую базу, проверяет ограждение и применяет миграции. Повторный запуск ничего не меняет.                                                                                                                                                |
| `npm run db:test:seed:catalog` | То же заполнение для тестовой БД из TEST_DATABASE_URL. Ограждение CLI выполняется до транзакции, проверка подключения Prisma Client и запись — в одной транзакции.                                                                                             |
| `npm run db:test:seed`         | Добавляет в тестовую БД полный набор искусственных данных MB-405 с тем же ограждением. Повтор ничего не меняет и сообщает «добавлено строк: 0».                                                                                                                |
| `npm run test:db`              | Запускает тесты `apps/api/test/db/**/*.db-spec.ts`. Перед тестами выполняет ту же подготовку, что `db:test:setup`.                                                                                                                                             |

Справочник не заполняется автоматически ни при запуске приложения, ни при миграции. Полный набор предназначен только для тестовых баз, в рабочую он не записывается.

`seedCatalog` в [catalog.ts](../src/db/catalog.ts) выполняет `INSERT … ON CONFLICT DO NOTHING` и сверяет фактические строки:

| Состояние              | Результат                                                     |
| ---------------------- | ------------------------------------------------------------- |
| Категории нет          | Создаёт пару ID и имени, `"created"`                          |
| ID и имя совпадают     | Успешный повтор без изменений, `"existing"`                   |
| ID занят другим именем | `CatalogConflictError`, данные не меняются                    |
| Имя занято другим ID   | `CatalogConflictError`, данные не меняются, ID не подменяется |

Одновременные запуски ждут друг друга на уникальных индексах: ровно один создаёт запись, остальные завершаются успешным повтором. Регистр и пробелы в названиях категорий уникальность не учитывает: `name` уникален дословно по модели; названия задают только команды заполнения, поэтому MB-405 дополнительную канонизацию не вводит.

## Схема и миграции

Миграция [20261214153437_accounts_catalog](migrations/20261214153437_accounts_catalog/migration.sql) создаёт account, session, post, category, post_category, post_tag и interest. Основную часть SQL сгенерировал `prisma migrate dev --create-only`, блоки с пометкой «Вручную» дописаны до первого применения:

- функция `canonical_key(text)`;
- уникальные индексы `account_email_key` и `account_nickname_key` по `canonical_key(email)` и `canonical_key(nickname)`;
- 12 CHECK-ограничений модели: непустые почта, ник и имя категории; ключ сессии ровно 32 байта; `issued_at < expires_at <= issued_at + 168 часов`; положительные `byte_size`, `width`, `height`; `revision >= 1`; `state_changed_at >= published_at`; непустые `source` и `usage_basis` при `own_work = false` с явной проверкой NULL; соответствие `tag_key` и `label`.

Prisma Schema Language не выражает эти объекты. По проверке на Prisma 7.10.1 `migrate diff` и `migrate dev` их не удаляют и не считают расхождением. Все внешние ключи — `ON DELETE RESTRICT ON UPDATE RESTRICT`. UUID по умолчанию создаёт `gen_random_uuid()`, время `issued_at`, `published_at` и `state_changed_at` — `CURRENT_TIMESTAMP` по часам БД. В схеме эти поля помечены `@default(dbgenerated())`: при `@default(now())` Prisma Client подставлял бы время приложения, что показал тест. `CURRENT_TIMESTAMP` равен времени начала транзакции, поэтому при создании публикации `state_changed_at = published_at`.

**Ограничение `dbgenerated()` без выражения.** Prisma не знает конкретного значения по умолчанию, поэтому `migrate diff` остаётся пустым, даже если DEFAULT этих трёх столбцов, `created_at` библиотеки и жалобы или `last_active_at` ленты изменён или удалён. Пустой diff не подтверждает сохранность DEFAULT. Её проверяют [schema.db-spec.ts](../test/db/schema.db-spec.ts) по `pg_catalog` и тесты времени БД в [constraints.db-spec.ts](../test/db/constraints.db-spec.ts), [library.db-spec.ts](../test/db/library.db-spec.ts) и [feed-reports.db-spec.ts](../test/db/feed-reports.db-spec.ts). Изменение этих DEFAULT оформляется отдельной миграцией вручную и проверяется теми же тестами.

Новая схема БД оформляется новой миграцией: измените `schema.prisma`, выполните `npx prisma migrate dev --create-only --name <имя>`, проверьте или дополните SQL, затем `npx prisma migrate dev` и `npm run db:generate`. Применённые миграции не переписываются, `migrate reset` не используется. `migrate dev` создаёт и удаляет временную теневую базу, поэтому пользователю PostgreSQL нужно право CREATEDB; у пользователя `membox` из compose.yaml оно есть.

### Библиотека (MB-403)

Миграция [20261214190933_library](migrations/20261214190933_library/migration.sql) добавляет четыре таблицы. Миграция MB-402 не изменена: её контрольную сумму проверяет [migrations.db-spec.ts](../test/db/migrations.db-spec.ts).

| Таблица         | Первичный ключ                     | Внешние ключи                                                                                                               | Индекс                         |
| --------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| post_like       | (user_id, post_id)                 | user_id → account, post_id → post; RESTRICT                                                                                 | (post_id, created_at, user_id) |
| saved_post      | (user_id, post_id)                 | user_id → account, post_id → post; RESTRICT                                                                                 | (post_id, created_at, user_id) |
| collection      | (owner_id, id)                     | owner_id → account; RESTRICT                                                                                                | —                              |
| collection_item | (owner_id, collection_id, post_id) | (owner_id, collection_id) → collection(owner_id, id); (owner_id, post_id) → saved_post(user_id, post_id); ON DELETE CASCADE | (owner_id, post_id)            |

Все внешние ключи — `ON UPDATE RESTRICT`. CASCADE есть только у двух составных ключей `collection_item`: удаление коллекции снимает её состав, снятие сохранения — его членство во всех коллекциях владельца. Лайк, сохранение и коллекции других владельцев при этом не меняются.

**Составные связи в Prisma.** Обе связи `CollectionItem` используют общий столбец `ownerId`: `fields: [ownerId, collectionId]` и `fields: [ownerId, postId]`. Prisma 7.10.1 принимает такие связи, `migrate dev --create-only` генерирует оба составных FK с нужными действиями, а `migrate diff` после применения пуст. Поэтому принадлежность сохранения и коллекции одному владельцу обеспечивает сама БД, в том числе при прямом SQL. Независимых FK `collection_item` на account или post нет. При записи через Prisma Client `ownerId` задаётся один раз и входит в обе связи.

Вручную в миграцию дописаны `DEFAULT CURRENT_TIMESTAMP` для `post_like.created_at` и `saved_post.created_at` (поля помечены `@default(dbgenerated())`, как время MB-402) и CHECK `collection_name_check`: `canonical_key(name) <> ''`. Уникальности имён коллекций и ограничения длины модель не задаёт. Повторный лайк или сохранение не создаёт вторую строку благодаря первичному ключу; сохранение первой даты при повторе через `ON CONFLICT DO NOTHING` — логика MB-406.

### История, лента и жалобы (MB-404)

Миграция [20261215144545_feed_reports](migrations/20261215144545_feed_reports/migration.sql) добавляет пять таблиц, [20261215164702_guest_viewed](migrations/20261215164702_guest_viewed/migration.sql) — guest_viewed. Прежние миграции не изменены, их контрольные суммы проверяет [migrations.db-spec.ts](../test/db/migrations.db-spec.ts).

| Таблица      | Ключи                                                | Внешние ключи                                                                                           | CHECK и индексы                                                                            |
| ------------ | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| viewed       | PK (user_id, post_id)                                | user_id → account CASCADE; post_id → post RESTRICT                                                      | —                                                                                          |
| feed_run     | PK id, создаёт клиент                                | session_hash → session CASCADE                                                                          | next_page ≥ 0; expires_at ≤ last_active_at + 24 часа; индексы (expires_at), (session_hash) |
| guest_viewed | PK (run_id, post_id)                                 | run_id → feed_run CASCADE; post_id → post RESTRICT                                                      | —                                                                                          |
| feed_page    | PK (run_id, page_no)                                 | run_id → feed_run CASCADE                                                                               | page_no ≥ 0                                                                                |
| feed_item    | PK (run_id, page_no, position), UQ (run_id, post_id) | (run_id, page_no) → feed_page CASCADE; post_id → post RESTRICT                                          | position от 0 до 9                                                                         |
| report       | PK id, UQ (reporter_id, request_key)                 | reporter_id, reviewer_id → account; post_id → post; (post_id, removed_tag_key) → post_tag; все RESTRICT | reason непуста; согласованность решения; индекс (decision, created_at, id)                 |

- **Гостевые исключения.** guest_viewed хранит просмотры, переданные гостем в конкретную ленту. Отметка одной ленты не видна другой, даже в той же сессии, и удаляется вместе с лентой. Дополнительного индекса нет: проверка исключения и каскад идут по первичному ключу.
- **Решение.** `report_decision_check` допускает четыре состояния: открытая жалоба без полей решения, `keep` и `hide` с модератором и временем без тега, `remove_tag` с модератором, временем и тегом. Тест перебирает все 32 сочетания. Составной FK допускает только тег той же публикации. Пока тег указан в жалобе, строку `post_tag` нельзя удалить: снятие выставляет `blocked = true`.
- **Что остаётся сервису.** Роль модератора, справочник причин, предел `expires_at` по сроку сессии, порядок номеров порций и применение решения к публикации. Строка с `expires_at` раньше `last_active_at` допустима: такая лента просто истекла.
- **Повтор.** Одинаковые `request_key` или номер порции в двух транзакциях дают одну строку, вторая вставка получает `23505` или ничего не меняет при `ON CONFLICT DO NOTHING`.

### Полный набор данных (MB-405)

`seedTestData` в [seed.ts](../test/db/seed.ts) вызывает `seedCatalog` из MB-402 и заполняет все 17 таблиц. ID постоянные, даты отсчитываются от переданного момента: команда берёт текущее время, тесты — фиксированное. Вставки идут с `ON CONFLICT DO NOTHING` в одной транзакции: повтор дописывает только отсутствующие ключи и не меняет существующие строки.

| Область    | Случаи                                                                                                                                                                                                          |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Аккаунты   | Автор, читатель с интересом «Работа», друг без категорий, модератор. Почта в домене `example.invalid`, общий искусственный пароль `SEED_PASSWORD`. Токенов к сессиям набора нет, войти можно только по паролю.  |
| Публикации | 14 мемов в 4 категориях: двухкатегорийный, без подписи, скрытый и удалённый.                                                                                                                                    |
| Поиск      | Совпадение в подписи и категории одного мема, похожий более длинный тег, снятый тег.                                                                                                                            |
| Библиотека | Коллекция с видимым, скрытым и удалённым мемом, пустая и чужая коллекции.                                                                                                                                       |
| Лента      | Веса 2 и 1 для раскладки 3 + 1, пятое место по голосам двух зрителей, реакция автора и действие восьмидневной давности. Гостевая лента с порцией, где первый мем скрыт после выдачи, и отметкой в guest_viewed. |
| Жалобы     | Две открытые и по одной с решениями keep, remove_tag и hide.                                                                                                                                                    |

- **Даты стареют.** Окно популярности — 7 суток, сессия — 168 часов, лента — 24 часа. Повтор старые даты не обновляет. Для свежих сроков укажите в TEST_DATABASE_URL новую базу с именем на `_test`, выполните `db:test:setup` и `db:test:seed`.
- **Изображения.** Размер и формат взяты из локальных [фикстур прототипа](../../../prototypes/ui/README.md), `object_key` — UUID, как в MB-301. Сами файлы в S3 не загружаются: адаптер MB-301 ещё не в `main`.

[seed.db-spec.ts](../test/db/seed.db-spec.ts) проверяет набор на чистой базе и на базе MB-402 с данными, повтор командой и запросы модели, в том числе порядок 4+1 через `rankPage` из MB-103. Ограничения всех 17 таблиц уже проверяли прежние тесты, повторно они не написаны:

| Таблицы                                                             | Тест ограничений                                   |
| ------------------------------------------------------------------- | -------------------------------------------------- |
| account, session, post, category, post_category, post_tag, interest | [constraints](../test/db/constraints.db-spec.ts)   |
| post_like, saved_post, collection, collection_item                  | [library](../test/db/library.db-spec.ts)           |
| viewed, feed_run, guest_viewed, feed_page, feed_item, report        | [feed-reports](../test/db/feed-reports.db-spec.ts) |
| Все 17: столбцы, ключи, индексы, CHECK                              | [schema](../test/db/schema.db-spec.ts)             |

### Планы запросов

[query-plans.db-spec.ts](../test/db/query-plans.db-spec.ts) наполняет временную базу, для каждого дополнительного индекса из DATABASE.md выполняет `EXPLAIN (ANALYZE)` с индексом и без него и проверяет, что планировщик выбирает индекс и оценка стоимости ниже. Планы печатает `npx vitest run --config apps/api/test/db/vitest.config.ts --reporter=verbose query-plans`. Замер 15 декабря 2026 года, PostgreSQL 17.12 в Docker на Windows, 10 000 публикаций, 1000 аккаунтов:

| Индекс                                   | Строк в таблице | Размер  | С индексом: cost, мс | Без индекса: cost, мс |
| ---------------------------------------- | --------------- | ------- | -------------------- | --------------------- |
| post(state, published_at, id)            | 10 000          | 856 КБ  | 0,89; 0,09           | 503; 3,16             |
| post(author_id, state, published_at, id) | 10 000          | 1032 КБ | 2,39; 0,06           | 324; 0,78             |
| post_category(category_id, post_id)      | 20 000          | 1216 КБ | 49,8; 0,25           | 398; 1,30             |
| post_tag(tag_key, blocked, post_id)      | 30 000          | 2120 КБ | 6,21; 0,09           | 625; 3,00             |
| post_like(post_id, created_at, user_id)  | 60 000          | 4512 КБ | 4,49; 0,15           | 1700; 3,98            |
| saved_post(post_id, created_at, user_id) | 63 000          | 4768 КБ | 4,49; 0,14           | 1784; 4,60            |
| collection_item(owner_id, post_id)       | 126 000         | 4992 КБ | 8,44; 0,06           | 296; 0,35             |
| session(expires_at)                      | 5000            | 216 КБ  | 9,05; 0,08           | 127; 0,69             |
| feed_run(expires_at)                     | 10 000          | 408 КБ  | 31,3; 0,18           | 363; 0,64             |
| feed_run(session_hash)                   | 10 000          | 536 КБ  | 11,7; 0,07           | 338; 0,68             |
| report(decision, created_at, id)         | 20 000          | 1736 КБ | 14,5; 0,07           | 591; 2,19             |

- **Очередь жалоб: порядок важен.** Запрос должен сортировать по `ORDER BY decision, created_at, id` при `WHERE decision IS NULL`. С `ORDER BY created_at, id` PostgreSQL не считает `IS NULL` равенством, читает все открытые жалобы и сортирует их: cost 453 и 2,0 мс на 1000 открытых.
- **collection_item(owner_id, post_id)** заметно помогает только большой библиотеке. Для владельца со 120 строками состава первичный ключ почти не уступал: cost 9,63 против 8,44. В таблице — владелец с 6000 строк.
- **Стоимость записи.** Вставка 20 000 строк, медиана: feed_run 876 мс с двумя индексами и 802 мс без них, около 9 %. Для report разница в пределах шума: 2,05 и 2,25 с. На одну строку это сотые доли миллисекунды, поэтому индексы оставлены.

### Канонический ключ

`canonical_key(value text) RETURNS text` — единая функция ключа для индексов, CHECK и поиска. Она `IMMUTABLE STRICT PARALLEL SAFE`, тело записано в форме `RETURN` и не зависит от `search_path`:

1. Обрезает с обоих краёв те же 25 пробельных символов, что `String.prototype.trim()` в JavaScript: табуляцию, переводы строк, VT, FF, пробелы категории Zs, включая NBSP и U+3000, U+2028, U+2029 и BOM. Тест сравнивает этот набор со всеми кодовыми точками Unicode в текущем Node.
2. Приводит строку к Unicode NFC.
3. Переводит в нижний регистр встроенной детерминированной колляцией `pg_c_utf8` PostgreSQL 17. Она одинаково обрабатывает латиницу и кириллицу и не зависит от локали ОС контейнера.

Точки и суффиксы с плюсом в почте сохраняются. Ключ вычисляет только PostgreSQL. `toLowerCase()` в JavaScript отличается от простого отображения регистра, например для `İ`, поэтому сервер не вычисляет ключ сам и не принимает его от клиента. Проверка «непусто» в TypeScript через `value.trim() === ""` совпадает с CHECK.

Поиск аккаунта для MB-102 выполняется параметризованным запросом. Значение передаётся параметром, а не подстановкой строки, и запрос использует индекс `account_email_key`:

```ts
const rows = await prisma.$queryRaw<{ id: string }[]>`
  SELECT id::text FROM account
  WHERE canonical_key(email) = canonical_key(${email})`;
```

Ник ищется так же через `canonical_key(nickname)`. `$queryRawUnsafe` с конкатенацией пользовательского ввода не используется. Prisma не знает об индексах по выражению, поэтому `findUnique({ where: { email } })` недоступен. Нарушение уникальности при регистрации — ошибка PostgreSQL 23505. Через `prisma.account.create` она приходит как `P2002`, имя индекса `account_email_key` или `account_nickname_key` лежит в `meta.driverAdapterError.cause.constraint.index`. Через `$executeRaw` она приходит как `P2010` с `originalCode` 23505.

### Хэштеги

Решение для MB-303 (участник 3). На входе допускается одна необязательная ведущая `#`, приложение снимает её. В `label` хранится отображаемое название без ведущей `#` с исходным регистром, в `tag_key` — `canonical_key(label)`. CHECK требует равенства, непустого ключа и отсутствия `#` в начале ключа. Поэтому пустой тег и ввод с несколькими ведущими `#` отклоняются. Повтор тега в другом регистре у той же публикации отклоняет первичный ключ `(post_id, tag_key)`.

### Правила приложения

CHECK не проверяют максимальный размер файла, число пикселей и MIME: это делает MB-301. Неизменяемость автора, ключа изображения, времени публикации и `issued_at`, допустимые переходы состояния и обязательная категория публикации остаются правилами серверных модулей, триггеров нет.

## Prisma Client

Генератор `prisma-client` создаёт TypeScript-клиент в `apps/api/src/db/generated/` с настройками `moduleFormat = "esm"` и `importFileExtension = "ts"`. Сгенерированный код не использует `enum` и `namespace`, поэтому работает в Node 24 без сборщика через type stripping, а после `npm run build` — из `apps/api/dist`. Prisma 7 подключается только через драйверный адаптер `@prisma/adapter-pg`.

[apps/api/src/db/client.ts](../src/db/client.ts) задаёт общий жизненный цикл:

- `getPrisma()` возвращает один клиент процесса по DATABASE_URL. Пока идёт закрытие, он бросает ошибку и не создаёт второй пул;
- `disconnectPrisma()` закрывает соединения при остановке процесса. Повторный вызов во время закрытия возвращает то же обещание. После ошибки клиент сохраняется, и закрытие можно повторить; после успеха следующий `getPrisma()` создаст новый клиент;
- `createPrismaClient(url, { max })` создаёт отдельный клиент с собственным пулом;
- `Db` — клиент или транзакция для функций, которым нужен только доступ к БД;
- `DbTransaction` — тип клиента внутри транзакции.

К `app.ts` клиент пока не подключён, это сделает участник 1. Пример транзакции для модулей:

```ts
import { getPrisma, type DbTransaction } from "../db/client.ts";

async function addTag(tx: DbTransaction, postId: string, label: string) {
  await tx.$executeRaw`
    INSERT INTO post_tag (post_id, tag_key, label)
    VALUES (${postId}::uuid, canonical_key(${label}), ${label})`;
}

await getPrisma().$transaction(async (tx) => {
  await addTag(tx, postId, "КотНаСозвоне");
  // Ошибка внутри функции откатывает все изменения транзакции.
});
```

Источники: [генераторы](https://www.prisma.io/docs/orm/prisma-schema/overview/generators), [PostgreSQL и адаптер](https://www.prisma.io/docs/orm/overview/databases/postgresql), [переход на Prisma 7](https://www.prisma.io/docs/orm/more/upgrade-guides/upgrading-versions/upgrading-to-prisma-7), [справочник схемы](https://www.prisma.io/docs/orm/reference/prisma-schema-reference), [изменение миграций](https://www.prisma.io/docs/orm/prisma-migrate/workflows/customizing-migrations), [неподдерживаемые возможности](https://www.prisma.io/docs/orm/prisma-migrate/workflows/unsupported-database-features), [теневая база](https://www.prisma.io/docs/orm/prisma-migrate/understanding-prisma-migrate/shadow-database), [заполнение](https://www.prisma.io/docs/orm/prisma-migrate/workflows/seeding), [колляция pg_c_utf8](https://www.postgresql.org/docs/17/collation.html), [normalize](https://www.postgresql.org/docs/17/functions-string.html), [CREATE FUNCTION](https://www.postgresql.org/docs/17/sql-createfunction.html), [String.prototype.trim](https://tc39.es/ecma262/#sec-string.prototype.trim).

## Тестовая БД

Решение описано в [ADR-007](../../../docs/DECISIONS.md#adr-007-отдельная-тестовая-бд-и-ограждение-тестов). Тесты используют отдельную базу `membox_test` в контейнере PostgreSQL из compose.yaml. Адрес задаётся переменной TEST_DATABASE_URL в корневом .env по образцу [.env.example](../../../.env.example).

Перед тестами нужен `npm run infra:up`. `db:test:setup` и globalSetup `test:db` сначала выполняют `ensureTestDatabase`, затем `migrateTestDatabase`. Вторая функция заново вызывает `assertTestDatabase` и только после этого запускает `prisma migrate deploy` с DATABASE_URL дочернего процесса, равной TEST_DATABASE_URL.

Тесты схемы, ограничений, справочника, библиотеки и истории миграций (`schema`, `constraints`, `catalog`, `migrated-database`, `library`, `feed-reports`, `query-plans`, `migrations`, `seed`) создают собственные временные отмеченные базы `mb402_*_test`, применяют к пустой базе миграции и удаляют базу в конце файла. Параметр `migrations` функции `createMigratedDatabase` применяет только перечисленные миграции: их копии во временном каталоге и отдельная конфигурация Prisma передаются тому же `migrateTestDatabase` после проверки ограждения. Так `migrations.db-spec.ts` накатывает следующие миграции поверх базы с данными после каждой предыдущей миграции. Удаление регистрируется сразу после подтверждённого `CREATE DATABASE` через обратный вызов `onCreated` в `ensureTestDatabase`, до отметки и проверки. Поэтому отказ отметки, аутентификации или миграции не оставляет базу на сервере, а одноимённую базу, созданную не этим вызовом, очистка не трогает. `drop()` выполняет все шаги и сообщает об отказах закрытия клиентов и удаления базы вместе в `AggregateError`. Тесты создают и удаляют временные базы со случайными именами через подключение DATABASE_URL на том же локальном сервере; содержимое рабочей базы не затрагивается. Удаляются только базы и таблицы, создание которых подтверждено в текущем запуске. Чужие подключения принудительно не завершаются. Если очистка не удалась, прогон завершается ошибкой со списком всех неудачных шагов.

`npm test` и `npm run check` не включают `*.db-spec.ts` и работают без Docker. Тестам БД и шагу CI, который их запускает, нужен Docker. Конфигурация тестов БД находится в [apps/api/test/db/vitest.config.ts](../test/db/vitest.config.ts).

### Ограждение рабочей БД

Тесты не стартуют, если хотя бы одно условие нарушено:

1. Заданы DATABASE_URL и TEST_DATABASE_URL со схемой `postgresql://` и без параметров запроса и фрагмента. Prisma CLI и драйвер pg разбирают параметры по-разному: например, `?port=` и `?host=` меняют сервер только для Prisma Client.
2. Имя тестовой базы состоит из `a-z`, `0-9`, `_`, оканчивается на `_test` и отличается от имени рабочей базы. Имена обеих баз не длиннее 63 байт: PostgreSQL молча усекает более длинные идентификаторы, и два разных имени могли бы привести в одну базу.
3. TEST_DATABASE_URL указывает на `127.0.0.1`, `localhost` или `[::1]`.
4. DATABASE_URL и TEST_DATABASE_URL указывают на один адрес сервера: хост и порт совпадают дословно, `localhost` и `127.0.0.1` считаются разными адресами. Тестовая база создаётся и проверяется через рабочее подключение, поэтому разные адреса не поддерживаются.
5. Подключение по TEST_DATABASE_URL возвращает ожидаемое `current_database()`, и база несёт отметку `membox-test-database` в `COMMENT ON DATABASE`.
6. Подключение по DATABASE_URL ведёт в базу с другим именем и без этой отметки.

Пункты 5 и 6 проверяются запросом через Prisma CLI к фактическому подключению. Имена сравниваются как `text`, без неявного усечения до 63 байт. Поэтому адрес, который выглядит иначе, но ведёт в рабочую базу, будет отклонён.

Запись в тестовую базу идёт через Prisma Client, поэтому [test-client.ts](../test/db/test-client.ts) проверяет и его подключение. `assertClientTestDatabase` сверяет `current_database()` и отметку базы. `createTestClient` возвращает клиент с одним проверенным соединением. `seedTestCatalog` выполняет ограждение CLI до транзакции, затем проверку клиента и запись в одной транзакции на одном соединении.

### Подготовка и отметка

`db:test:setup` и `test:db` определяют состояние базы по `pg_database` и ничего не меняют, пока оно не ясно:

- **Базы нет.** Подготовка создаёт её и ставит отметку. Отметку получает только база, которую создал этот запуск.
- **База отмечена.** Подготовка только проверяет ограждение, метаданные не меняются.
- **База существует без отметки.** Подготовка отказывает. Посторонний комментарий и данные не меняются, даже если пароль в TEST_DATABASE_URL неверен. Укажите другое имя или удалите базу сами, если она точно ваша.
- **Создание не подтверждено.** Например, параллельный запуск создал базу раньше. После неудачного `CREATE DATABASE` подготовка проверяет состояние до 20 раз. Пока база остаётся без отметки, после каждой проверки предусмотрена пауза 250 мс. К суммарным паузам до 5 секунд добавляется время выполнения запросов через Prisma CLI. Этот процесс сам отметку не ставит.

**N1. Одновременный первый запуск.** Если при первой проверке второй процесс видит уже созданную базу до того, как первый поставил отметку, он сразу останавливается с `MEMBOX_GUARD`. Это принятое ограничение MB-401. При параллельном запуске дождитесь успешного завершения первого процесса и повторите `npm run db:test:setup`. Если происхождение базы неизвестно, выберите другое имя. Не устанавливайте отметку вручную.

### Выполнение SQL через Prisma CLI

Ограждение работает до генерации клиента и до миграций, поэтому использует Prisma CLI, а не Prisma Client. Тестовые помощники вызывают `prisma db execute --stdin` и передают адрес дочернему процессу через DATABASE_URL. Команда возвращает только успех или ошибку, поэтому проверки оформлены как SQL-блоки `DO`, которые вызывают исключение при нарушении условия. Тесты различают ошибки подключения по кодам Prisma: P1000 — аутентификация, P1001 — сервер недоступен, P1003 — базы нет, P1013 — неверная строка подключения.

Пароль в выводе маскируется в сыром виде и в виде, где декодированы все корректные серии `%XX`. Одиночный или неполный `%` не ломает маскировку: например, для `A%40b%zz` маскируются и `A%40b%zz`, и `A@b%zz`. Действующий пароль никогда не передаётся в SQL, потому что PostgreSQL записал бы текст команды в серверный журнал. Маскировку проверяют модульные тесты на искусственных значениях с `$$`, кавычками, Unicode и `%`, а также имитация вывода дочернего процесса в `runPrismaSql`. По проверке на Prisma 7.10.1, при P1000, P1001, P1003 и P1013 CLI не печатает ни пароль, ни URL.

Идемпотентность подготовки не зависит от кодов ошибок Prisma. Блок `DO` через подключение DATABASE_URL определяет состояние базы и сообщает о нём маркерами `MEMBOX_DB_MISSING` и `MEMBOX_DB_UNMARKED`. `CREATE DATABASE` выполняется отдельным вызовом и единственным оператором: в PostgreSQL 17 у него нет `IF NOT EXISTS`, и его нельзя выполнить внутри блока транзакции, в том числе в `DO` или вместе с другими операторами одного запроса.

Источники: [db execute в Prisma 7](https://www.prisma.io/docs/orm/reference/prisma-cli-reference#db-execute), [изменения db execute в Prisma 7](https://www.prisma.io/docs/orm/more/upgrade-guides/upgrading-versions/upgrading-to-prisma-7), [коды ошибок Prisma 7](https://www.prisma.io/docs/orm/v7/reference/error-reference), [CREATE DATABASE](https://www.postgresql.org/docs/17/sql-createdatabase.html), [несколько операторов в одном запросе](https://www.postgresql.org/docs/17/protocol-flow.html#PROTOCOL-FLOW-MULTI-STATEMENT), [DO](https://www.postgresql.org/docs/17/sql-do.html), [pg_database](https://www.postgresql.org/docs/17/catalog-pg-database.html), [COMMENT](https://www.postgresql.org/docs/17/sql-comment.html), [функции сведений о сеансе](https://www.postgresql.org/docs/17/functions-info.html), [globalSetup в Vitest](https://v4.vitest.dev/config/globalsetup).

### Неполадки

- `Не задана переменная TEST_DATABASE_URL` — добавьте строку из .env.example и подставьте пароль PostgreSQL.
- P1001 — инфраструктура не запущена: `npm run infra:up`.
- P1000 — пароль в URL не совпадает с паролем инициализации тома PostgreSQL.
- `MEMBOX_GUARD: база … уже существует без отметки тестовой базы` — в TEST_DATABASE_URL указана чужая база. Выберите другое имя.
- `DATABASE_URL и TEST_DATABASE_URL должны указывать на один адрес сервера` — приведите хост и порт обоих адресов к одному виду, например `127.0.0.1:5432`.
- `Очистка завершилась с … ошибк(ами)` — тест не смог удалить свою временную базу или таблицу, например из-за открытого подключения. Закройте подключение и удалите перечисленные ресурсы вручную.
- `Cannot find module './generated/client.ts'` — клиент не сгенерирован: `npm run db:generate`.
- `relation "account" does not exist` — миграции не применены: `npm run db:migrate` для рабочей БД или `npm run db:test:setup` для тестовой.
- `Категория «Работа» (…) не добавлена: ID или имя уже заняты другой записью` — согласованный ID занят другим названием или «Работа» записана с другим ID. Команда не меняет чужие записи. Проверьте перечисленные строки и исправьте их сами.
- `… не должна содержать параметры запроса или фрагмент` — уберите из DATABASE_URL или TEST_DATABASE_URL часть после `?` или `#`.
