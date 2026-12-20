import { expect, test, type Browser, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createS3 } from "../apps/api/src/modules/media/storage.ts";
import { SEED_PASSWORD, seedImages } from "../apps/api/test/db/seed.ts";

async function register(page: Page, name: string) {
  await page.goto("/register");
  await page.getByLabel("Почта").fill(name + "@example.test");
  await page.getByLabel("Пароль").fill("учебная фраза для проверки");
  await page.getByLabel("Ник").fill(name);
  await page.getByRole("button", { name: "Зарегистрироваться" }).click();
  await page.getByRole("button", { name: "Пропустить" }).click();
  await expect(page.getByRole("feed")).toBeVisible();
}

async function login(page: Page, name: string) {
  await page.getByLabel("Почта").fill(name + "@example.invalid");
  await page.getByLabel("Пароль").fill(SEED_PASSWORD);
  const login = page.waitForResponse(
    (r) => r.url().endsWith("/api/session") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Войти" }).click();
  const response = await login;
  expect(
    response.status(),
    "Вход: HTTP " + response.status() + " (429 — исчерпан лимит попыток)",
  ).toBe(200);
  await expect(page).not.toHaveURL(/\/login$/);
}

// Новый гость каждый раз, иначе мем мог исчезнуть просто из-за просмотра.
async function checkFeed(browser: Browser, path: string, visible: boolean) {
  const guest = await browser.newPage();
  try {
    await guest.goto("/");
    const feed = guest.getByRole("feed");
    const cards = feed.getByRole("article");
    await expect(cards.first()).toBeVisible();
    const end = guest.getByRole("button", { name: "Проверить новые" });
    await expect
      .poll(
        async () => {
          await guest.evaluate(() =>
            window.scrollTo(0, document.documentElement.scrollHeight),
          );
          return end.isVisible();
        },
        { message: "Дойти до конца ленты", timeout: 15000 },
      )
      .toBe(true);
    await expect(feed.locator(`a[href="${path}"]`)).toHaveCount(
      visible ? 1 : 0,
    );
    if (!visible) {
      await guest.goto(path);
      await expect(guest.getByText("Публикация недоступна")).toBeVisible();
      expect((await guest.request.get("/api" + path + "/image")).status()).toBe(
        404,
      );
    }
  } finally {
    await guest.close();
  }
}

test("защита MVP: публикация, две коллекции, жалоба по ссылке и скрытие", async ({
  browser,
  page: author,
}) => {
  if (process.env.S3_ENDPOINT !== "http://127.0.0.1:9000")
    throw Error("Нужен локальный SeaweedFS");
  const Bucket = process.env.S3_BUCKET;
  if (!Bucket || !/^membox-test-[0-9a-f-]{36}$/.test(Bucket))
    throw Error("Нужен временный бакет");
  const s3 = createS3();
  if ((await s3.listBuckets()).Buckets?.some((b) => b.Name === Bucket))
    throw Error("Бакет уже существует");
  await s3.createBucket({ Bucket });
  try {
    for (const {
      objectKey: Key,
      file,
      metadata: { mime: ContentType },
    } of seedImages) {
      await s3.putObject({
        Bucket,
        Key,
        ContentType,
        Body: readFileSync(file),
      });
    }
    const viewer = await browser.newPage({
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const friend = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const moderator = await browser.newPage();
    try {
      const suffix = Date.now().toString(36);
      const tag = "demo" + suffix;
      const caption = "Кофе перед защитой " + suffix;
      await register(author, tag);
      await author
        .getByRole("button", { name: "Создать", exact: true })
        .click();
      const form = author.getByRole("dialog");
      await form
        .getByLabel("Изображение")
        .setInputFiles("prototypes/ui/media/coffee.png");
      await form.getByRole("button", { name: "Работа" }).click();
      await form.getByLabel("Подпись").fill(caption);
      await form.getByLabel("Хэштеги").fill(tag);
      await form.getByLabel("Чужая работа").check();
      await form
        .getByLabel("Источник")
        .fill("https://github.com/scikit-image/scikit-image");
      await form
        .getByLabel("Основание для использования")
        .fill("Учебная фикстура scikit-image");
      await form.getByRole("button", { name: "Опубликовать" }).click();
      await expect(author).toHaveURL(/\/posts\/[0-9a-f-]{36}$/);
      const path = new URL(author.url()).pathname;
      const byline = author.getByRole("link", { name: "@" + tag });
      await expect(byline).toHaveAttribute("href", /^\/profiles\//);
      const profile = (await byline.getAttribute("href"))!;
      await checkFeed(browser, path, true);
      const card = viewer.locator(`main a[href="${path}"]`);
      await register(viewer, "v" + tag);
      await viewer.goto("/collections");
      const albums = viewer.getByRole("region", { name: "Мои коллекции" });
      const names = ["Утро " + tag, "Защита " + tag];
      const paths: string[] = [];
      for (const name of names) {
        await albums.getByLabel("Название коллекции").fill(name);
        await albums.getByRole("button", { name: "Создать коллекцию" }).click();
        const link = albums.getByRole("link", { name });
        await expect(link).toContainText("0 мемов");
        paths.push((await link.getAttribute("href"))!);
      }
      await viewer.goto("/search");
      // Подстрока есть в теге, но отдельного тега с таким именем нет.
      await viewer.getByRole("searchbox").fill("#" + tag.slice(1));
      await viewer.getByRole("button", { name: "Найти" }).click();
      await expect(viewer.getByText("Совпадений нет.")).toBeVisible();
      await expect(card).toHaveCount(0);
      await viewer.getByRole("searchbox").fill("#" + tag);
      await viewer.getByRole("button", { name: "Найти" }).click();
      await expect(card).toHaveCount(1);
      const search = viewer.url();
      await card.click();
      await expect(
        viewer.getByRole("heading", { name: "Просмотр мема" }),
      ).toBeVisible();
      await viewer.getByRole("button", { name: "Сохранить мем" }).click();
      await expect(viewer.getByText("Мем сохранён.")).toBeVisible();
      await viewer.getByRole("button", { name: "Выбрать коллекции" }).click();
      const dialog = viewer.getByRole("dialog");
      for (const name of names)
        await dialog.getByRole("checkbox", { name }).check();
      await dialog.getByRole("button", { name: "Готово" }).click();
      await expect(viewer.getByText("Коллекции обновлены.")).toBeVisible();
      await viewer.getByRole("button", { name: "Поделиться ссылкой" }).click();
      await expect(viewer.getByText("Ссылка скопирована")).toBeVisible();
      const share = await viewer.evaluate(() => navigator.clipboard.readText());
      expect(share).toBe(author.url());
      for (const target of [...paths, profile]) {
        await viewer.goto(target);
        await expect(card).toHaveCount(1);
      }
      await friend.goto(share);
      const image = friend.getByRole("img", { name: caption });
      await expect(image).toHaveJSProperty("naturalWidth", 600);
      const src = await image.getAttribute("src");
      await friend.getByRole("button", { name: "Пожаловаться" }).click();
      await expect(friend).toHaveURL(/\/login$/);
      await login(friend, "friend");
      await expect(friend).toHaveURL(share);
      await friend.getByLabel("Нерелевантный хэштег").check();
      await friend.getByRole("button", { name: "Отправить жалобу" }).click();
      await expect(
        friend.getByText("Жалоба отправлена", { exact: true }),
      ).toBeVisible();
      await moderator.goto("/login");
      await login(moderator, "moderator");
      await moderator.goto("/moderation");
      await moderator.getByRole("button", { name: new RegExp(suffix) }).click();
      const review = moderator.getByRole("region", { name: "Разбор жалобы" });
      await expect(review.getByRole("img", { name: caption })).toHaveJSProperty(
        "naturalWidth",
        600,
      );
      await review.getByRole("button", { name: "Скрыть" }).click();
      await moderator.getByRole("button", { name: "Подтвердить" }).click();
      await expect(
        moderator.getByText("Решение принято. Обращение закрыто."),
      ).toBeVisible();
      await friend.reload();
      await expect(friend.getByText("Публикация недоступна")).toBeVisible();
      expect((await friend.request.get(src!)).status()).toBe(404);
      const hidden: [string, string][] = [
        [search, "Совпадений нет."],
        [profile, "Здесь пока нет публикаций."],
        ...paths.map((p): [string, string] => [
          p,
          "В этой коллекции пока нет мемов.",
        ]),
      ];
      for (const [target, empty] of hidden) {
        await viewer.goto(target);
        await expect(viewer.getByText(empty)).toBeVisible();
        await expect(card).toHaveCount(0);
      }
      await checkFeed(browser, path, false);
    } finally {
      await Promise.all([viewer.close(), friend.close(), moderator.close()]);
    }
  } finally {
    const { Contents = [] } = await s3.listObjectsV2({ Bucket });
    for (const { Key } of Contents) await s3.deleteObject({ Bucket, Key });
    await s3.deleteBucket({ Bucket });
    s3.destroy();
  }
});
