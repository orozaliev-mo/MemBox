-- MB-403: библиотека — лайки, сохранения и личные коллекции (docs/DATABASE.md,
-- ADR-004). Основную часть, включая составные FK с общим owner_id, сгенерировал
-- `prisma migrate dev --create-only` из schema.prisma. Блоки с пометкой
-- «Вручную» Prisma Schema Language не выражает.
--
-- collection_item ссылается двумя составными FK с общим owner_id:
-- (owner_id, collection_id) -> collection(owner_id, id) и
-- (owner_id, post_id) -> saved_post(user_id, post_id). Поэтому в коллекцию
-- попадает только собственное сохранение владельца коллекции, даже при
-- прямом SQL. Оба FK — ON DELETE CASCADE: удаление коллекции снимает её
-- состав, снятие сохранения — его членство во всех коллекциях. Остальные FK —
-- ON DELETE RESTRICT, все — ON UPDATE RESTRICT.

-- CreateTable
CREATE TABLE "post_like" (
    "user_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "post_like_pkey" PRIMARY KEY ("user_id","post_id")
);

-- CreateTable
CREATE TABLE "saved_post" (
    "user_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "saved_post_pkey" PRIMARY KEY ("user_id","post_id")
);

-- CreateTable
CREATE TABLE "collection" (
    "owner_id" UUID NOT NULL,
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,

    CONSTRAINT "collection_pkey" PRIMARY KEY ("owner_id","id")
);

-- CreateTable
CREATE TABLE "collection_item" (
    "owner_id" UUID NOT NULL,
    "collection_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,

    CONSTRAINT "collection_item_pkey" PRIMARY KEY ("owner_id","collection_id","post_id")
);

-- CreateIndex
CREATE INDEX "post_like_post_id_created_at_user_id_idx" ON "post_like"("post_id", "created_at", "user_id");

-- CreateIndex
CREATE INDEX "saved_post_post_id_created_at_user_id_idx" ON "saved_post"("post_id", "created_at", "user_id");

-- CreateIndex
CREATE INDEX "collection_item_owner_id_post_id_idx" ON "collection_item"("owner_id", "post_id");

-- AddForeignKey
ALTER TABLE "post_like" ADD CONSTRAINT "post_like_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "account"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "post_like" ADD CONSTRAINT "post_like_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "post"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "saved_post" ADD CONSTRAINT "saved_post_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "account"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "saved_post" ADD CONSTRAINT "saved_post_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "post"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "collection" ADD CONSTRAINT "collection_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "account"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "collection_item" ADD CONSTRAINT "collection_item_owner_id_collection_id_fkey" FOREIGN KEY ("owner_id", "collection_id") REFERENCES "collection"("owner_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "collection_item" ADD CONSTRAINT "collection_item_owner_id_post_id_fkey" FOREIGN KEY ("owner_id", "post_id") REFERENCES "saved_post"("user_id", "post_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- Вручную: время действия по часам БД, как issued_at и published_at в MB-402.
-- В schema.prisma поля объявлены @default(dbgenerated()), чтобы Prisma Client
-- не подставлял время приложения; само значение по умолчанию задаёт SQL.
-- Повторная установка через ON CONFLICT DO NOTHING сохраняет первую дату.
ALTER TABLE "post_like" ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "saved_post" ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP;

-- Вручную: имя коллекции непусто после обрезки пробельных символов, по
-- каноническому ключу MB-402, как имя категории. Уникальности имён и
-- ограничения длины модель не задаёт.
ALTER TABLE "collection"
    ADD CONSTRAINT "collection_name_check" CHECK ("canonical_key"("name") <> '');
