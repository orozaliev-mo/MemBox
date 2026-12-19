import { expect, test, type Page, type Request } from "@playwright/test";

// MB-405 даёт 12 видимых мемов. В S3 набор не пишет, подменяем только байты картинок.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const pagePath = /\/api\/feeds\/[0-9a-f-]{36}\/pages\/(\d+)$/;

/**
 * Лента из total мемов.
 * delay(pageNo) — задержать ответ, мс.
 */
async function feed(
  page: Page,
  total: number,
  options: {
    tall?: boolean;
    delay?: (pageNo: number) => number;
  } = {},
) {
  const requested: number[] = [];
  if (total < 12) {
    // Часть каталога уже просмотрена в этом браузере (ID набора MB-405).
    const watched = Array.from(
      { length: 12 - total },
      (_, i) => "00000000-0000-4000-8000-" + String(2001 + i).padStart(12, "0"),
    );
    await page.addInitScript(
      (guest) =>
        localStorage.setItem(
          "membox.views",
          JSON.stringify({ guest, members: {} }),
        ),
      watched,
    );
  }
  page.on("request", (req) => {
    const match = pagePath.exec(req.url());
    if (match) requested.push(Number(match[1]));
  });
  if (options.delay || options.tall) {
    await page.route(pagePath, async (route) => {
      const pageNo = Number(pagePath.exec(route.request().url())![1]);
      const response = await route.fetch();
      const wait = options.delay?.(pageNo) ?? 0;
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      if (options.tall && response.ok()) {
        // Запас высоты для проверки восстановления координат.
        const json = await response.json();
        for (const item of json.items) item.image.height = 2 * item.image.width;
        return route.fulfill({ response, json });
      }
      return route.fulfill({ response });
    });
  }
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
      const first = page.waitForResponse(/\/pages\/0$/);
      const second = page.waitForResponse(/\/pages\/1$/);
      const viewed = page.waitForResponse("**/api/views");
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
      const pages = await Promise.all(
        [first, second].map(async (response) => (await response).json()),
      );
      expect(pages.map((p) => p.items.length)).toEqual([10, 2]);
      const posts = pages.flatMap((p) => p.items);
      expect(new Set(posts.map((p) => p.id)).size).toBe(12);
      expect(alts).toEqual(
        posts.map((p) => p.caption ?? "Изображение публикации"),
      );
      expect((await viewed).status()).toBe(204);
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
      const requested = await feed(page, 12);
      // Теряем ответ ровно один раз, уже после фиксации страницы в PostgreSQL.
      await page.route(
        /\/api\/feeds\/[^/]+\/pages\/1$/,
        async (route) => {
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          await route.abort("failed");
        },
        { times: 1 },
      );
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
    await feed(page, 12, { tall: true });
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
      tall: true,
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
