import { test, expect, type Page } from "@playwright/test";
import { openEmptyFeed } from "./support/rail-geometry.js";

// MB-201: оболочка Grid на трёх ширинах смартфона и на компьютере.
const viewports = [
  { name: "смартфон 360", width: 360, height: 780, mobile: true },
  { name: "смартфон 390", width: 390, height: 844, mobile: true },
  { name: "смартфон 430", width: 430, height: 932, mobile: true },
  { name: "компьютер", width: 1440, height: 900, mobile: false },
];

const nav = (page: Page) =>
  page.getByRole("navigation", { name: "Основная навигация" });

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
}

for (const viewport of viewports) {
  test.describe(viewport.name, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("навигация расположена по макету Grid", async ({ page }) => {
      await page.goto("/");
      await expect(
        page.getByRole("heading", { level: 1, name: "Лента" }),
      ).toBeVisible();
      const box = await nav(page).boundingBox();
      expect(box).not.toBeNull();
      if (viewport.mobile) {
        // Нижняя панель на всю ширину, прижата к низу окна.
        expect(Math.round(box!.y + box!.height)).toBe(viewport.height);
        expect(Math.round(box!.width)).toBeGreaterThanOrEqual(
          viewport.width - 8,
        );
        for (const link of await nav(page).getByRole("link").all()) {
          const target = await link.boundingBox();
          expect(target!.height).toBeGreaterThanOrEqual(44);
          expect(target!.width).toBeGreaterThanOrEqual(44);
        }
        const toggle = await page
          .getByRole("button", { name: /тему/ })
          .boundingBox();
        expect(toggle!.width).toBeGreaterThanOrEqual(44);
        expect(toggle!.height).toBeGreaterThanOrEqual(44);
      } else {
        // Боковая колонка 168 px слева, содержимое начинается правее.
        // Колонка целиком — область <nav> (CR-6).
        const rail = nav(page);
        expect((await rail.boundingBox())!.width).toBe(168);
        expect(box!.x).toBeLessThan(168);
        expect(
          (await page.getByRole("main").boundingBox())!.x,
        ).toBeGreaterThanOrEqual(168);
      }
      await expectNoHorizontalOverflow(page);
    });

    test("переход по навигации и прямая ссылка", async ({ page }) => {
      await page.goto("/");
      await nav(page).getByRole("link", { name: "Коллекции" }).click();
      await expect(page).toHaveURL(/\/collections$/);
      await expect(
        page.getByRole("heading", { level: 1, name: "Коллекции" }),
      ).toBeVisible();
      await expect(
        nav(page).getByRole("link", { name: "Коллекции" }),
      ).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("main")).toBeFocused();

      await page.goto("/posts/00000000-0000-4000-8000-000000000001");
      await expect(
        page.getByRole("heading", { level: 1, name: "Просмотр мема" }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(page);
    });

    test("тема и фокус работают с клавиатуры", async ({ page }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await page.goto("/search");
      const html = page.locator("html");
      await expect(html).toHaveAttribute("data-theme", "light");

      // Первый Tab — ссылка «К содержимому», она становится видимой.
      await page.keyboard.press("Tab");
      const skip = page.getByRole("link", { name: "К содержимому" });
      await expect(skip).toBeFocused();
      await expect(skip).toBeInViewport();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("main")).toBeFocused();

      // Кнопка темы достижима Tab-ом, срабатывает от Enter и Space и показывает контур фокуса.
      const toggle = page.getByRole("button", { name: "Включить тёмную тему" });
      await page.keyboard.press("Shift+Tab");
      for (
        let i = 0;
        i < 10 &&
        !(await toggle.evaluate((el) => el === document.activeElement));
        i++
      )
        await page.keyboard.press("Shift+Tab");
      await expect(toggle).toBeFocused();
      const outline = await toggle.evaluate(
        (el) => getComputedStyle(el).outlineStyle,
      );
      expect(outline).toBe("solid");
      await page.keyboard.press("Enter");
      await expect(html).toHaveAttribute("data-theme", "dark");
      const darkBg = await page.evaluate(
        () => getComputedStyle(document.body).backgroundColor,
      );
      expect(darkBg).toBe("rgb(20, 21, 25)");
      await page.keyboard.press("Space");
      await expect(html).toHaveAttribute("data-theme", "light");
      await page.keyboard.press("Space");

      // Выбор переживает перезагрузку.
      await page.reload();
      await expect(html).toHaveAttribute("data-theme", "dark");
      await expectNoHorizontalOverflow(page);
    });
  });
}

test("страница объявляет viewport-fit=cover для безопасной области", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    "content",
    /viewport-fit=cover/,
  );
});

test.describe("тема до запуска приложения", () => {
  // JS приложения удерживается, пока снимок не сделан: CSS уже применён, а React
  // ещё не отрисовал оболочку. Запросы отпускаются в finally при любом исходе.
  // Снимок берётся одним вызовом без автоповтора, иначе проверка дождалась бы React.
  async function snapshotBeforeApp(page: Page) {
    let releaseScripts = () => {};
    const scriptsReleased = new Promise<void>((resolve) => {
      releaseScripts = resolve;
    });
    await page.route("**/assets/*.js", async (route) => {
      await scriptsReleased;
      await route.continue().catch(() => {});
    });
    try {
      await page.goto("/", { waitUntil: "commit" });
      await page.waitForFunction(() =>
        [...document.styleSheets].some((sheet) =>
          sheet.href?.includes("/assets/"),
        ),
      );
      return await page.evaluate(() => ({
        appRendered:
          (document.getElementById("root")?.childElementCount ?? 0) > 0,
        theme: document.documentElement.dataset.theme ?? null,
        background: getComputedStyle(document.body).backgroundColor,
      }));
    } finally {
      releaseScripts();
    }
  }

  test("сохранённая тёмная тема не мигает светлым фоном", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() =>
      localStorage.setItem("membox-theme", "dark"),
    );
    expect(await snapshotBeforeApp(page)).toEqual({
      appRendered: false,
      theme: "dark",
      background: "rgb(20, 21, 25)",
    });
  });

  test("без сохранённого выбора сразу берётся системная тёмная тема", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await snapshotBeforeApp(page)).toEqual({
      appRendered: false,
      theme: "dark",
      background: "rgb(20, 21, 25)",
    });
  });
});

test.describe("порядок Tab на смартфоне", () => {
  test.use({ viewport: { width: 360, height: 780 } });

  test("совпадает с визуальным: шапка, содержимое, нижняя панель", async ({
    page,
  }) => {
    await openEmptyFeed(page);
    await expect(page.getByRole("status")).toHaveText("Сервер доступен");
    // «Создать» в заголовке (ADR-011) доступна после подтверждения сессии.
    await expect(page.getByRole("button", { name: "Создать" })).toBeEnabled();
    // Части оболочки проверяются точно, содержимое <main> — только как
    // непрерывный участок: его состав меняется по задачам экранов.
    const order: { name: string; y: number; part: string }[] = [];
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        return {
          name: el.getAttribute("aria-label") ?? el.textContent ?? "",
          y: el.getBoundingClientRect().top,
          part: el.closest("main")
            ? "main"
            : el.closest("nav[aria-label='Основная навигация']")
              ? "nav"
              : "shell",
        };
      });
      order.push(stop);
      if (stop.part === "nav" && stop.name === "Мой профиль") break;
    }
    const header = order.slice(0, 3);
    const content = order.slice(3, -4);
    const panel = order.slice(-4);
    expect(header.map((item) => [item.part, item.name])).toEqual([
      ["shell", "К содержимому"],
      ["shell", "MemBox — лента"],
      ["shell", "Включить тёмную тему"],
    ]);
    // Минимум «Создать» в заголовке (ADR-011); все остановки — внутри <main>.
    expect(content.length).toBeGreaterThanOrEqual(1);
    expect(content.every((item) => item.part === "main")).toBe(true);
    expect(panel.map((item) => [item.part, item.name])).toEqual([
      ["nav", "Лента"],
      ["nav", "Поиск"],
      ["nav", "Коллекции"],
      ["nav", "Мой профиль"],
    ]);
    // После ссылки «К содержимому» фокус движется только сверху вниз.
    const tops = order.slice(1).map((item) => item.y);
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
  });
});
