import { test, expect, type Page } from "@playwright/test";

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
        const rail = page.locator("nav").locator("..");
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
