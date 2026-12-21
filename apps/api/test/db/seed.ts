// Полный набор искусственных данных тестовой БД (MB-405): аккаунты,
// публикации, поиск, библиотека, лента и жалобы — все 17 таблиц модели.
// Команда `npm run db:test:seed`; рабочая БД этими данными не заполняется.
import { statSync } from "node:fs";
import { join } from "node:path";
import { TEST_CATEGORY, seedCatalog } from "../../src/db/catalog.ts";
import type { Db } from "../../src/db/client.ts";
import type { Continuation } from "../../src/modules/feed/ranking/rank.ts";
import { repoRoot } from "./prisma-sql.ts";

// Все ID постоянные: повтор попадает в те же ключи.
const uuid = (group: number, n: number) =>
  `00000000-0000-4000-8000-${String(group * 1000 + n).padStart(12, "0")}`;

export const CATEGORY = {
  work: TEST_CATEGORY.id,
  study: uuid(0, 2),
  animals: uuid(0, 3),
  games: uuid(0, 4),
} as const;

export const ACCOUNT = {
  author: uuid(1, 1),
  reader: uuid(1, 2),
  friend: uuid(1, 3),
  moderator: uuid(1, 4),
} as const;

export const POST = {
  work1: uuid(2, 1),
  work2: uuid(2, 2),
  work3: uuid(2, 3),
  work4: uuid(2, 4),
  study1: uuid(2, 5),
  study2: uuid(2, 6),
  game: uuid(2, 7),
  popular: uuid(2, 8),
  rival: uuid(2, 9),
  workMarked: uuid(2, 10),
  workLiked: uuid(2, 11),
  studySaved: uuid(2, 12),
  hidden: uuid(2, 13),
  deleted: uuid(2, 14),
} as const;

export const GUEST_RUN = uuid(4, 1);

/** Пароль всех аккаунтов набора. Искусственный, только для тестовой БД. */
export const SEED_PASSWORD = "membox-seed-only";
const PASSWORD_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$NsMj56xX/GvkqBH20OUxbw$5POBUWWfkc1Q0Qpw2XCe3A0/uWEoZRBtTuqSbGSLB8Q";

// Локальные фикстуры прототипа (prototypes/ui/README.md). В БД попадают
// только метаданные: адаптер MB-301 выдаёт случайный ключ на каждую запись,
// и повтор команды создавал бы новые объекты в S3.
const IMAGES = [
  { file: "astronaut.png", mime: "image/png", width: 512, height: 512 },
  { file: "camera.png", mime: "image/png", width: 512, height: 512 },
  { file: "chelsea.png", mime: "image/png", width: 451, height: 300 },
  { file: "coffee.png", mime: "image/png", width: 600, height: 400 },
  { file: "moon.png", mime: "image/png", width: 512, height: 512 },
  { file: "rocket.jpg", mime: "image/jpeg", width: 640, height: 427 },
].map(({ file, ...image }) => {
  const path = join(repoRoot, "prototypes/ui/media", file);
  return {
    file: path,
    metadata: { ...image, byteSize: BigInt(statSync(path).size) },
  };
});

interface SeedPost {
  id: string;
  /** Сколько часов назад опубликован. */
  age: number;
  topics: string[];
  caption?: string;
  state?: "hidden" | "deleted";
  /** Сколько часов назад сменилось состояние. */
  changed?: number;
  revision?: number;
}

const { work, study, animals, games } = CATEGORY;
const POSTS: SeedPost[] = [
  // Непросмотренные кандидаты читателя, от свежих к старым.
  { id: POST.work1, age: 1, topics: [work], caption: "Работа мечты" },
  { id: POST.study1, age: 2, topics: [study], revision: 2 },
  { id: POST.game, age: 3, topics: [games], caption: "Ещё один уровень" },
  { id: POST.work2, age: 4, topics: [work], caption: "Кот на созвоне" },
  { id: POST.study2, age: 5, topics: [study], caption: "Ночь перед сдачей" },
  { id: POST.work3, age: 6, topics: [work], caption: "Пятница, 17:59" },
  { id: POST.work4, age: 7, topics: [work], caption: "Правки после релиза" },
  { id: POST.rival, age: 216, topics: [animals, games], caption: "Кот-геймер" },
  { id: POST.popular, age: 240, topics: [animals], caption: "Просто кот" },
  // Отмеченные и просмотренные: веса «Работа» 2, «Учёба» 1.
  { id: POST.workMarked, age: 480, topics: [work], caption: "Понедельник" },
  { id: POST.workLiked, age: 481, topics: [work], caption: "Открытый офис" },
  { id: POST.studySaved, age: 482, topics: [study], caption: "Первая пара" },
  // Недоступные. Читатель их сохранил, но веса темам они не дают.
  {
    id: POST.hidden,
    age: 0.5,
    topics: [animals],
    caption: "Скрыт модератором",
    state: "hidden",
    changed: 0.2,
    revision: 2,
  },
  {
    id: POST.deleted,
    age: 100,
    topics: [games],
    caption: "Удалён автором",
    state: "deleted",
    changed: 50,
    revision: 2,
  },
];

export const seedImages = POSTS.map((_, index) => ({
  ...IMAGES[index % IMAGES.length]!,
  objectKey: uuid(3, index + 1),
}));

/**
 * Добавляет набор и возвращает число новых строк. Даты отсчитываются от
 * `now`. Повтор дописывает только отсутствующие ключи и не меняет
 * существующие строки, в том числе их даты. Вызывать в транзакции.
 */
export async function seedTestData(db: Db, now: Date): Promise<number> {
  const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
  const { author, reader, friend, moderator } = ACCOUNT;
  const skipDuplicates = true;
  let added = (await seedCatalog(db)) === "created" ? 1 : 0;
  const add = async (result: Promise<{ count: number }>) => {
    added += (await result).count;
  };

  await add(
    db.category.createMany({
      data: [
        { id: study, name: "Учёба" },
        { id: animals, name: "Животные" },
        { id: games, name: "Игры" },
      ],
      skipDuplicates,
    }),
  );
  await add(
    db.account.createMany({
      data: Object.entries(ACCOUNT).map(([name, id]) => ({
        id,
        email: `${name}@example.invalid`,
        nickname: `seed-${name}`,
        passwordHash: PASSWORD_HASH,
        role: name === "moderator" ? "moderator" : "member",
        // friend завершил выбор без категорий, author его ещё не видел.
        interestsDone: name === "reader" || name === "friend",
      })),
      skipDuplicates,
    }),
  );
  await add(
    db.interest.createMany({
      data: [{ userId: reader, categoryId: work }],
      skipDuplicates,
    }),
  );
  await add(
    db.session.createMany({
      // Ключи заданы напрямую, токенов к ним нет: войти по ним нельзя.
      data: [null, reader].map((userId, index) => ({
        tokenHash: Buffer.alloc(32, index + 1),
        userId,
        csrfSecret: Buffer.alloc(32, index + 1),
        issuedAt: ago(1),
        expiresAt: ago(-167),
      })),
      skipDuplicates,
    }),
  );

  await add(
    db.post.createMany({
      data: POSTS.map((post, index) => ({
        id: post.id,
        authorId: author,
        publishedAt: ago(post.age),
        stateChangedAt: ago(post.changed ?? post.age),
        revision: post.revision ?? 1,
        state: post.state ?? "visible",
        caption: post.caption ?? null,
        ownWork: false,
        source: "https://github.com/scikit-image/scikit-image",
        usageBasis: "Учебная фикстура из набора scikit-image",
        objectKey: seedImages[index]!.objectKey,
        ...seedImages[index]!.metadata,
      })),
      skipDuplicates,
    }),
  );
  await add(
    db.postCategory.createMany({
      data: POSTS.flatMap(({ id, topics }) =>
        topics.map((categoryId) => ({ postId: id, categoryId })),
      ),
      skipDuplicates,
    }),
  );
  await add(
    db.postTag.createMany({
      data: [
        { postId: POST.work1, tagKey: "созвон", label: "Созвон" },
        { postId: POST.work2, tagKey: "созвонпятницы", label: "СозвонПятницы" },
        // Снят решением модератора.
        {
          postId: POST.study1,
          tagKey: "созвон",
          label: "созвон",
          blocked: true,
        },
      ],
      skipDuplicates,
    }),
  );

  await add(
    db.postLike.createMany({
      data: [
        { userId: reader, postId: POST.workMarked, createdAt: ago(470) },
        { userId: reader, postId: POST.workLiked, createdAt: ago(470) },
        // popular: два зрителя, friend ещё и сохранил — голос всё равно один.
        { userId: friend, postId: POST.popular, createdAt: ago(24) },
        { userId: moderator, postId: POST.popular, createdAt: ago(48) },
        // rival: один голос, реакция автора не считается.
        { userId: friend, postId: POST.rival, createdAt: ago(24) },
        { userId: author, postId: POST.rival, createdAt: ago(1) },
      ],
      skipDuplicates,
    }),
  );
  await add(
    db.savedPost.createMany({
      data: [
        { userId: reader, postId: POST.workMarked, createdAt: ago(470) },
        { userId: reader, postId: POST.studySaved, createdAt: ago(470) },
        { userId: reader, postId: POST.deleted, createdAt: ago(80) },
        { userId: reader, postId: POST.hidden, createdAt: ago(0.4) },
        { userId: friend, postId: POST.popular, createdAt: ago(24) },
        // Восемь суток назад: вне недельного окна популярности.
        { userId: moderator, postId: POST.rival, createdAt: ago(192) },
      ],
      skipDuplicates,
    }),
  );
  const [box, empty, foreign] = [uuid(5, 1), uuid(5, 2), uuid(5, 3)] as const;
  await add(
    db.collection.createMany({
      data: [
        { ownerId: reader, id: box, name: "Рабочее" },
        { ownerId: reader, id: empty, name: "Пустая" },
        { ownerId: friend, id: foreign, name: "Коты" },
      ],
      skipDuplicates,
    }),
  );
  await add(
    db.collectionItem.createMany({
      data: [
        ...[POST.workMarked, POST.hidden, POST.deleted].map((postId) => ({
          ownerId: reader,
          collectionId: box,
          postId,
        })),
        { ownerId: friend, collectionId: foreign, postId: POST.popular },
      ],
      skipDuplicates,
    }),
  );

  await add(
    db.viewed.createMany({
      data: [POST.workMarked, POST.workLiked, POST.studySaved].map(
        (postId) => ({ userId: reader, postId }),
      ),
      skipDuplicates,
    }),
  );
  await add(
    db.feedRun.createMany({
      data: {
        id: GUEST_RUN,
        sessionHash: Buffer.alloc(32, 1),
        lastActiveAt: now,
        expiresAt: ago(-24),
        nextPage: 1,
        continuation: {
          mode: "general",
          position: 0,
          pending: [],
          assigned: [],
          previous: [work],
        } satisfies Continuation,
      },
      skipDuplicates,
    }),
  );
  await add(
    db.guestViewed.createMany({
      data: [{ runId: GUEST_RUN, postId: POST.study1 }],
      skipDuplicates,
    }),
  );
  await add(
    db.feedPage.createMany({
      data: [{ runId: GUEST_RUN, pageNo: 0 }],
      skipDuplicates,
    }),
  );
  await add(
    db.feedItem.createMany({
      // Первый мем скрыли уже после выдачи.
      data: [POST.hidden, POST.game, POST.work1].map((postId, position) => ({
        runId: GUEST_RUN,
        pageNo: 0,
        position,
        postId,
      })),
      skipDuplicates,
    }),
  );

  // Две открытые жалобы и по одной на каждое решение.
  const report = (n: number, reporterId: string, postId: string) => ({
    id: uuid(6, n),
    requestKey: uuid(7, n),
    reporterId,
    postId,
  });
  await add(
    db.report.createMany({
      data: [
        {
          ...report(1, reader, POST.work2),
          reason: "rights",
          note: "Искусственное пояснение к жалобе.",
          createdAt: ago(1),
        },
        {
          ...report(2, friend, POST.rival),
          reason: "other",
          createdAt: ago(30),
        },
        {
          ...report(3, reader, POST.deleted),
          reason: "harassment",
          createdAt: ago(70),
          decision: "keep",
          reviewerId: moderator,
          decidedAt: ago(60),
        },
        {
          ...report(4, reader, POST.study1),
          reason: "irrelevant_tag",
          createdAt: ago(1.5),
          decision: "remove_tag",
          reviewerId: moderator,
          decidedAt: ago(1),
          removedTagKey: "созвон",
        },
        {
          ...report(5, friend, POST.hidden),
          reason: "privacy",
          createdAt: ago(0.4),
          decision: "hide",
          reviewerId: moderator,
          decidedAt: ago(0.2),
        },
      ],
      skipDuplicates,
    }),
  );
  return added;
}
