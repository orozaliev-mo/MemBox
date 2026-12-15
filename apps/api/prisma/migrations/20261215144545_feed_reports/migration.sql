-- MB-404: история просмотров, лента и жалобы (docs/DATABASE.md, ADR-004).
-- Завершает схему из 16 таблиц. Основную часть сгенерировал
-- `prisma migrate dev --create-only`. Блоки с пометкой «Вручную» Prisma
-- Schema Language не выражает.

-- CreateEnum
CREATE TYPE "report_decision" AS ENUM ('keep', 'remove_tag', 'hide');

-- CreateTable
CREATE TABLE "viewed" (
    "user_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,

    CONSTRAINT "viewed_pkey" PRIMARY KEY ("user_id","post_id")
);

-- CreateTable
CREATE TABLE "feed_run" (
    "id" UUID NOT NULL,
    "session_hash" BYTEA NOT NULL,
    "last_active_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "next_page" INTEGER NOT NULL DEFAULT 0,
    "continuation" JSONB NOT NULL,

    CONSTRAINT "feed_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feed_page" (
    "run_id" UUID NOT NULL,
    "page_no" INTEGER NOT NULL,

    CONSTRAINT "feed_page_pkey" PRIMARY KEY ("run_id","page_no")
);

-- CreateTable
CREATE TABLE "feed_item" (
    "run_id" UUID NOT NULL,
    "page_no" INTEGER NOT NULL,
    "position" SMALLINT NOT NULL,
    "post_id" UUID NOT NULL,

    CONSTRAINT "feed_item_pkey" PRIMARY KEY ("run_id","page_no","position")
);

-- CreateTable
CREATE TABLE "report" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reporter_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "request_key" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "decision" "report_decision",
    "reviewer_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "removed_tag_key" TEXT,

    CONSTRAINT "report_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "feed_run_expires_at_idx" ON "feed_run"("expires_at");

-- CreateIndex
CREATE INDEX "feed_run_session_hash_idx" ON "feed_run"("session_hash");

-- CreateIndex
CREATE UNIQUE INDEX "feed_item_run_id_post_id_key" ON "feed_item"("run_id", "post_id");

-- CreateIndex
CREATE INDEX "report_decision_created_at_id_idx" ON "report"("decision", "created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "report_reporter_id_request_key_key" ON "report"("reporter_id", "request_key");

-- AddForeignKey
ALTER TABLE "viewed" ADD CONSTRAINT "viewed_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "account"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "viewed" ADD CONSTRAINT "viewed_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "post"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "feed_run" ADD CONSTRAINT "feed_run_session_hash_fkey" FOREIGN KEY ("session_hash") REFERENCES "session"("token_hash") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "feed_page" ADD CONSTRAINT "feed_page_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "feed_run"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "feed_item" ADD CONSTRAINT "feed_item_run_id_page_no_fkey" FOREIGN KEY ("run_id", "page_no") REFERENCES "feed_page"("run_id", "page_no") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "feed_item" ADD CONSTRAINT "feed_item_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "post"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report" ADD CONSTRAINT "report_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "account"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report" ADD CONSTRAINT "report_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "account"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report" ADD CONSTRAINT "report_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "post"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report" ADD CONSTRAINT "report_post_id_removed_tag_key_fkey" FOREIGN KEY ("post_id", "removed_tag_key") REFERENCES "post_tag"("post_id", "tag_key") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Вручную: время по часам БД, как в MB-402 и MB-403 (@default(dbgenerated())).
ALTER TABLE "feed_run" ALTER COLUMN "last_active_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "report" ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP;

-- Вручную: номера с нуля, до десяти мест в порции, окно ленты не длиннее
-- 24 часов. Предел по сроку сессии проверяет сервис: CHECK видит одну строку.
ALTER TABLE "feed_run"
    ADD CONSTRAINT "feed_run_next_page_check" CHECK ("next_page" >= 0),
    ADD CONSTRAINT "feed_run_expires_at_check" CHECK (
        "expires_at" <= "last_active_at" + interval '24 hours'
    );
ALTER TABLE "feed_page"
    ADD CONSTRAINT "feed_page_page_no_check" CHECK ("page_no" >= 0);
ALTER TABLE "feed_item"
    ADD CONSTRAINT "feed_item_position_check" CHECK ("position" BETWEEN 0 AND 9);

-- Вручную: у открытой жалобы нет полей решения; у закрытой обязательны
-- модератор и время, а снятый тег указан только и всегда для remove_tag.
-- Условия построены на IS NULL: CHECK с результатом NULL считался бы выполненным.
ALTER TABLE "report"
    ADD CONSTRAINT "report_reason_check" CHECK ("canonical_key"("reason") <> ''),
    ADD CONSTRAINT "report_decision_check" CHECK (
        CASE WHEN "decision" IS NULL
            THEN "reviewer_id" IS NULL AND "decided_at" IS NULL AND "removed_tag_key" IS NULL
            ELSE "reviewer_id" IS NOT NULL AND "decided_at" IS NOT NULL
                AND ("decision" = 'remove_tag') = ("removed_tag_key" IS NOT NULL)
        END
    );
