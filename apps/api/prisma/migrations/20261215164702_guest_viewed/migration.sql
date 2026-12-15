-- MB-404: временные исключения гостевой ленты (docs/DATABASE.md, ADR-004).
-- Отдельная миграция: feed_reports уже применена. SQL полностью сгенерирован
-- `prisma migrate dev --create-only`.

-- CreateTable
CREATE TABLE "guest_viewed" (
    "run_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,

    CONSTRAINT "guest_viewed_pkey" PRIMARY KEY ("run_id","post_id")
);

-- AddForeignKey
ALTER TABLE "guest_viewed" ADD CONSTRAINT "guest_viewed_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "feed_run"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "guest_viewed" ADD CONSTRAINT "guest_viewed_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "post"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
