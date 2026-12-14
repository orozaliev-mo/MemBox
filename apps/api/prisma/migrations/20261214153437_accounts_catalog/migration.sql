-- MB-402: семь таблиц аккаунтов и каталога (docs/DATABASE.md, ADR-004, ADR-008).
-- Основную часть сгенерировал `prisma migrate dev --create-only`. Блоки с
-- пометкой «Вручную» Prisma Schema Language не выражает; Prisma 7.10.1 не
-- удаляет их при следующих миграциях (проверено `migrate diff`).

-- Вручную: канонический ключ для почты, ника и тега (ADR-008). Обрезает те же
-- 25 пробельных символов, что String.prototype.trim() в JavaScript, затем
-- приводит к Unicode NFC и нижнему регистру встроенной детерминированной
-- колляцией pg_c_utf8, не зависящей от локали ОС. Тело в стандартной форме
-- RETURN разбирается при создании, поэтому не зависит от search_path.
CREATE FUNCTION "canonical_key"(value text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    RETURN lower(
        normalize(
            btrim(value, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'),
            NFC
        ) COLLATE "pg_c_utf8"
    );

-- CreateEnum
CREATE TYPE "account_role" AS ENUM ('member', 'moderator');

-- CreateEnum
CREATE TYPE "post_state" AS ENUM ('visible', 'hidden', 'deleted');

-- CreateTable
CREATE TABLE "account" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" TEXT NOT NULL,
    "nickname" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" "account_role" NOT NULL DEFAULT 'member',
    "interests_done" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session" (
    "token_hash" BYTEA NOT NULL,
    "user_id" UUID,
    "csrf_secret" BYTEA NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "session_pkey" PRIMARY KEY ("token_hash")
);

-- CreateTable
CREATE TABLE "post" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "author_id" UUID NOT NULL,
    "published_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "state_changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "caption" TEXT,
    "state" "post_state" NOT NULL DEFAULT 'visible',
    "own_work" BOOLEAN NOT NULL,
    "source" TEXT,
    "usage_basis" TEXT,
    "object_key" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "byte_size" BIGINT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,

    CONSTRAINT "post_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "category" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,

    CONSTRAINT "category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_category" (
    "post_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,

    CONSTRAINT "post_category_pkey" PRIMARY KEY ("post_id","category_id")
);

-- CreateTable
CREATE TABLE "post_tag" (
    "post_id" UUID NOT NULL,
    "tag_key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "blocked" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "post_tag_pkey" PRIMARY KEY ("post_id","tag_key")
);

-- CreateTable
CREATE TABLE "interest" (
    "user_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,

    CONSTRAINT "interest_pkey" PRIMARY KEY ("user_id","category_id")
);

-- CreateIndex
CREATE INDEX "session_expires_at_idx" ON "session"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "post_object_key_key" ON "post"("object_key");

-- CreateIndex
CREATE INDEX "post_state_published_at_id_idx" ON "post"("state", "published_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "post_author_id_state_published_at_id_idx" ON "post"("author_id", "state", "published_at" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "category_name_key" ON "category"("name");

-- CreateIndex
CREATE INDEX "post_category_category_id_post_id_idx" ON "post_category"("category_id", "post_id");

-- CreateIndex
CREATE INDEX "post_tag_tag_key_blocked_post_id_idx" ON "post_tag"("tag_key", "blocked", "post_id");

-- AddForeignKey
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "account"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "post" ADD CONSTRAINT "post_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "account"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "post_category" ADD CONSTRAINT "post_category_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "post"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "post_category" ADD CONSTRAINT "post_category_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "category"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "post_tag" ADD CONSTRAINT "post_tag_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "post"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "interest" ADD CONSTRAINT "interest_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "account"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "interest" ADD CONSTRAINT "interest_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "category"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Вручную: регистронезависимая уникальность почты и ника. Два независимых
-- уникальных индекса по выражению; ключ вычисляется из самого поля при любой
-- вставке и правке, включая прямой SQL.
CREATE UNIQUE INDEX "account_email_key" ON "account"("canonical_key"("email"));
CREATE UNIQUE INDEX "account_nickname_key" ON "account"("canonical_key"("nickname"));

-- Вручную: CHECK-ограничения модели. Пустота проверяется по каноническому
-- ключу, то есть после обрезки тех же пробельных символов.
ALTER TABLE "account"
    ADD CONSTRAINT "account_email_check" CHECK ("canonical_key"("email") <> ''),
    ADD CONSTRAINT "account_nickname_check" CHECK ("canonical_key"("nickname") <> '');

ALTER TABLE "session"
    ADD CONSTRAINT "session_token_hash_check" CHECK (octet_length("token_hash") = 32),
    ADD CONSTRAINT "session_expires_at_check" CHECK (
        "issued_at" < "expires_at" AND "expires_at" <= "issued_at" + interval '168 hours'
    );

-- source и usage_basis проверяются на NULL явно: canonical_key(NULL) = NULL,
-- а CHECK с результатом NULL считается выполненным.
ALTER TABLE "post"
    ADD CONSTRAINT "post_byte_size_check" CHECK ("byte_size" > 0),
    ADD CONSTRAINT "post_width_check" CHECK ("width" > 0),
    ADD CONSTRAINT "post_height_check" CHECK ("height" > 0),
    ADD CONSTRAINT "post_revision_check" CHECK ("revision" >= 1),
    ADD CONSTRAINT "post_state_changed_at_check" CHECK ("state_changed_at" >= "published_at"),
    ADD CONSTRAINT "post_source_check" CHECK (
        "own_work" OR (
            "source" IS NOT NULL AND "usage_basis" IS NOT NULL
            AND "canonical_key"("source") <> '' AND "canonical_key"("usage_basis") <> ''
        )
    );

ALTER TABLE "category"
    ADD CONSTRAINT "category_name_check" CHECK ("canonical_key"("name") <> '');

-- label хранит отображаемое название без ведущей решётки, tag_key — его
-- канонический ключ. Пустой тег и тег, начинающийся с #, отклоняются.
ALTER TABLE "post_tag"
    ADD CONSTRAINT "post_tag_key_check" CHECK (
        "tag_key" = "canonical_key"("label") AND "tag_key" <> '' AND left("tag_key", 1) <> '#'
    );
