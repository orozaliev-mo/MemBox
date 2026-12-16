import { expect, test, type Page, type Request } from "@playwright/test";

// MB-205. Сессия, категории и SPA — настоящие, ответы ленты — по схемам
// Run, FeedPage и Post из docs/openapi.json.
// shortcut: подмена /api/feeds и /api/views до MB-105, убрать после интеграции.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const sizes = [
  [720, 960],
  [800, 600],
  [600, 1400],
  [720, 720],
  [640, 900],
  [900, 500],
  [720, 1280],
  [500, 500],
  [700, 1000],
  [1000, 700],
  [600, 800],
  [720, 2000],
] as const;
const posts = sizes.map(([width, height], index) => {
  const id = `00000000-0000-4000-8000-00000000e${String(index + 1).padStart(3, "0")}`;
  return {
    id,
    author: { id: "00000000-0000-4000-8000-0000000000e1", nickname: "kotofey" },
    publishedAt: "2026-12-11T12:00:00Z",
    caption: `Мем ${index + 1}`,
    categories: [
      { id: "00000000-0000-4000-8000-0000000000c1", name: "Работа" },
    ],
    tags: [],
    image: { url: `/api/posts/${id}/image`, width, height },
    sharePath: `/posts/${id}`,
    liked: false,
    saved: false,
  };
});

/** Каталог из total мемов: порции по 10, затем конец выдачи. */
function feedPage(pageNo: number, total: number) {
  const items = posts.slice(0, total).slice(pageNo * 10, pageNo * 10 + 10);
  const more = (pageNo + 1) * 10 < total;
  return {
    pageNo,
    nextPage: pageNo + 1,
    items,
    tail: more ? "more" : total === 0 ? "catalog_empty" : "check_new",
  };
}

const pagePath = /\/api\/feeds\/[0-9a-f-]{36}\/pages\/(\d+)$/;

/**
 * Лента из total мемов. fail(pageNo, attempt) — оборвать ответ порции;
 * delay(pageNo) — задержать ответ, мс.
 */
async function feed(
  page: Page,
  total: number,
  options: {
    fail?: (pageNo: number, attempt: number) => boolean;
    delay?: (pageNo: number) => number;
  } = {},
) {
  const requested: number[] = [];
  await page.route(/\/api\/feeds\/[0-9a-f-]{36}$/, (route) =>
    route.fulfill({
      json: {
        runId: route.request().url().split("/").at(-1),
        nextPage: 0,
        expiresAt: "2026-12-18T12:00:00Z",
      },
    }),
  );
  await page.route(pagePath, async (route) => {
    const pageNo = Number(pagePath.exec(route.request().url())![1]);
    const attempt = requested.filter((n) => n === pageNo).length;
    requested.push(pageNo);
    const wait = options.delay?.(pageNo) ?? 0;
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    if (options.fail?.(pageNo, attempt)) return route.abort("failed");
    return route.fulfill({ json: feedPage(pageNo, total) });
  });
  await page.route("**/api/views", (route) => route.fulfill({ status: 204 }));
  await page.route("**/api/posts/*/image", (route) =>
    route.fulfill({ body: png, contentType: "image/png" }),
  );
  return requested;
}

const cards = (page: Page) => page.getByRole("feed").getByRole("article");
const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

/** Позиция не сдвигается в следующих кадрах. */
async function expectStable(page: Page, expected: number) {
  const later = await page.evaluate(
    () =>
      new Promise<number>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => resolve(Math.round(window.scrollY))),
        ),
      ),
  );
  expect(later).toBe(expected);
}

for (const viewport of [
  { name: "смартфон 390", width: 390, height: 844 },
  { name: "компьютер 1280", width: 1280, height: 800 },
]) {
  test.describe(viewport.name, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("один мем: карточка, конец выдачи и «Проверить новые»", async ({
      page,
    }) => {
      const requested = await feed(page, 1);
      await page.goto("/");
      await expect(cards(page)).toHaveCount(1);
      await expect(
        page.getByRole("button", { name: "Проверить новые" }),
      ).toBeVisible();
      // Порция 0 одна; после просмотра у конца возможна одна актуализация (API.md, п. 6).
      expect(requested.filter((n) => n === 0)).toHaveLength(1);
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
    });

    test("10 мемов: одна порция, следующая — по «Проверить новые»", async ({
      page,
    }) => {
      const requested = await feed(page, 10);
      await page.goto("/");
      await expect(cards(page)).toHaveCount(10);
      await page.evaluate(() =>
        window.scrollTo(0, document.documentElement.scrollHeight),
      );
      await page.getByRole("button", { name: "Проверить новые" }).click();
      await expect.poll(() => requested.includes(1)).toBe(true);
      expect(requested.filter((n) => n === 0)).toHaveLength(1);
      await expect(cards(page)).toHaveCount(10);
    });

    test("12 мемов: порции 10 и 2, порядок выдачи и две колонки", async ({
      page,
    }) => {
      const requested = await feed(page, 12);
      await page.goto("/");
      // На широком экране ориентир виден сразу — порция 1 может прийти раньше проверки.
      await expect(cards(page).nth(9)).toBeVisible();
      await cards(page).nth(8).scrollIntoViewIfNeeded();
      await expect(cards(page)).toHaveCount(12);
      await page.evaluate(() =>
        window.scrollTo(0, document.documentElement.scrollHeight),
      );
      await expect(
        page.getByRole("button", { name: "Проверить новые" }),
      ).toBeVisible();
      // Порции 0 и 1 по одному разу; дальше — только актуализация после просмотров.
      expect(requested.slice(0, 2)).toEqual([0, 1]);
      expect(requested.filter((n) => n <= 1)).toEqual([0, 1]);
      const alts = await cards(page)
        .locator("img")
        .evaluateAll((imgs) =>
          imgs.map((img) => (img as HTMLImageElement).alt),
        );
      expect(alts).toEqual(posts.map((p) => p.caption));
      const lefts = await cards(page).evaluateAll((items) => [
        ...new Set(
          items.map((item) => Math.round(item.getBoundingClientRect().left)),
        ),
      ]);
      if (viewport.width <= 720) expect(lefts).toHaveLength(2);
      else expect(lefts.length).toBeGreaterThanOrEqual(2);
    });

    test("ошибка подгрузки: карточки остаются, «Повторить» — тот же номер", async ({
      page,
    }) => {
      const requested = await feed(page, 12, {
        fail: (pageNo, attempt) => pageNo === 1 && attempt === 0,
      });
      await page.goto("/");
      await expect(cards(page)).toHaveCount(10);
      await cards(page).nth(8).scrollIntoViewIfNeeded();
      await expect(page.getByText("Не удалось загрузить мемы")).toBeVisible();
      await expect(cards(page)).toHaveCount(10);
      const before = await scrollY(page);
      await page
        .getByText("Не удалось загрузить мемы")
        .locator("..")
        .getByRole("button", { name: "Повторить" })
        .click();
      await expect(cards(page)).toHaveCount(12);
      expect(requested).toEqual([0, 1, 1]);
      expect(await scrollY(page)).toBeGreaterThanOrEqual(before - 1);
    });
  });
}

test.describe("«Назад» и «Вперёд» к прокрученной ленте", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  /** Переход к мему без прокрутки к карточке (click() Playwright прокрутил бы). */
  async function openPost(page: Page) {
    await cards(page).nth(4).getByRole("link").first().dispatchEvent("click");
    await expect(page).toHaveURL(/\/posts\//);
    await expect.poll(() => scrollY(page)).toBe(0);
  }

  test("позиция возвращается по координатам", async ({ page }) => {
    await feed(page, 12);
    await page.goto("/");
    await expect(cards(page)).toHaveCount(10);
    await cards(page).nth(8).scrollIntoViewIfNeeded();
    await expect(cards(page)).toHaveCount(12);
    const target = await page.evaluate(() =>
      Math.min(1500, document.documentElement.scrollHeight - innerHeight - 40),
    );
    expect(target).toBeGreaterThan(800);
    await page.evaluate((y) => window.scrollTo(0, y), target);
    await expect.poll(() => scrollY(page)).toBe(target);

    await openPost(page);
    await page.goBack();
    await expect(cards(page)).toHaveCount(12);
    await expect.poll(() => scrollY(page)).toBe(target);
    await expectStable(page, target);

    await page.goForward();
    await expect(page).toHaveURL(/\/posts\//);
    await page.goBack();
    await expect.poll(() => scrollY(page)).toBe(target);
    await expectStable(page, target);
  });

  test("порция догружается асинхронно: позиция сохраняется до и после ответа", async ({
    page,
  }) => {
    let slow = false;
    const requested = await feed(page, 12, {
      delay: (pageNo) => (slow && pageNo === 1 ? 1500 : 0),
    });
    await page.goto("/");
    await expect(cards(page)).toHaveCount(10);
    // Позиция у ориентира: подгрузка начнётся, ответ задержан.
    slow = true;
    const target = await cards(page)
      .nth(7)
      .evaluate((el) =>
        Math.min(
          Math.round(el.getBoundingClientRect().top + window.scrollY - 100),
          document.documentElement.scrollHeight - innerHeight - 20,
        ),
      );
    await page.evaluate((y) => window.scrollTo(0, y), target);
    await expect.poll(() => scrollY(page)).toBe(target);
    await expect.poll(() => requested).toEqual([0, 1]);

    await openPost(page);
    await page.goBack();
    await expect(
      page.getByRole("heading", { level: 1, name: "Лента" }),
    ).toBeVisible();
    await expect.poll(() => scrollY(page)).toBe(target);
    await expect(cards(page)).toHaveCount(12);
    await expectStable(page, target);
    expect(requested).toEqual([0, 1]);
  });
});

// Подмена не должна задевать ничего, кроме ленты и просмотров.
test("запросы ленты уходят с runId в адресе", async ({ page }) => {
  const seen: Request[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/feeds/")) seen.push(request);
  });
  await feed(page, 1);
  await page.goto("/");
  await expect(cards(page)).toHaveCount(1);
  const runs = new Set(
    seen.map((request) => /feeds\/([0-9a-f-]{36})/.exec(request.url())![1]),
  );
  expect(runs.size).toBe(1);
  expect(seen.every((request) => request.method() === "PUT")).toBe(true);
});
