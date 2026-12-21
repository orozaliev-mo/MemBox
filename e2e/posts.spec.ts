import { expect, test } from "@playwright/test";
import { POST } from "../apps/api/test/db/seed.ts";

test("изображение MB-405 доступно через API уже в regression", async ({
  page,
}) => {
  await page.goto(`/posts/${POST.work1}`);
  await expect(
    page.getByRole("img", { name: "Работа мечты" }),
  ).toHaveJSProperty("naturalWidth", 512);
});

// MB-204, сценарий ссылки. Сессия и SPA — настоящие, ответы публикации и
// байты изображения — по схеме Post из docs/openapi.json.
// shortcut: page.route вместо сервера, убрать после MB-302.
const postId = "00000000-0000-4000-8000-0000000000e2";
const post = {
  id: postId,
  author: { id: "00000000-0000-4000-8000-0000000000e1", nickname: "kotofey" },
  publishedAt: "2026-12-11T12:00:00Z",
  caption: "Кот на созвоне",
  categories: [{ id: "00000000-0000-4000-8000-0000000000c1", name: "Работа" }],
  tags: ["созвон"],
  image: { url: `/api/posts/${postId}/image`, width: 720, height: 960 },
  sharePath: `/posts/${postId}`,
  liked: false,
  saved: false,
};
// PNG 1×1.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

test("гость открывает ссылку на мем и копирует её", async ({
  page,
  context,
  baseURL,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: baseURL,
  });
  await page.route(`**/api/posts/${postId}`, (route) =>
    route.fulfill({ json: post }),
  );
  await page.route(`**/api/posts/${postId}/image`, (route) =>
    route.fulfill({ body: png, contentType: "image/png" }),
  );

  await page.goto(post.sharePath);
  await expect(
    page.getByRole("heading", { name: "Кот на созвоне" }),
  ).toBeVisible();
  const image = page.locator("main img");
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(1);
  await expect(page.getByRole("link", { name: "@kotofey" })).toBeVisible();
  // Гостю блок автора не показывается.
  await expect(page.getByRole("button", { name: "Изменить" })).toHaveCount(0);

  await page.getByRole("button", { name: "Поделиться ссылкой" }).click();
  await expect(page.getByText("Ссылка скопирована")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    new URL(post.sharePath, baseURL).href,
  );
});

test("недоступная ссылка: «Публикация недоступна» без изображения", async ({
  page,
}) => {
  await page.route(`**/api/posts/${postId}`, (route) =>
    route.fulfill({
      status: 404,
      json: { code: "NOT_FOUND", message: "Ресурс недоступен." },
    }),
  );
  await page.goto(post.sharePath);
  await expect(
    page.getByText("Публикация недоступна", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("main img")).toHaveCount(0);
  await expect(page.getByText("Кот на созвоне")).toHaveCount(0);
  await page.getByRole("link", { name: "Перейти в ленту" }).click();
  await expect(page.getByRole("heading", { name: "Лента" })).toBeVisible();
});
