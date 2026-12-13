import { test as base, expect } from "@playwright/test";
import {
  emulateSafeArea,
  expectEveryItemFocusableAndVisible,
  expectFullyVisible,
  expectNoHorizontalOverflow,
  railNav,
  type Insets,
} from "./support/rail-geometry.js";

// MB-201, FR-1 и FR-2: боковая колонка при обычных полосах прокрутки Windows.
// Playwright по умолчанию запускает Chromium с --hide-scrollbars, и полоса
// не занимает места. Здесь флаг снят только для этого файла: общая
// конфигурация не меняется, остальные параметры запуска сохраняются.
const test = base.extend<object, object>({
  launchOptions: [
    async ({ launchOptions }, use) => {
      await use({ ...launchOptions, ignoreDefaultArgs: ["--hide-scrollbars"] });
    },
    { scope: "worker" },
  ],
});

const noInsets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

for (const viewport of [
  { width: 800, height: 260 },
  { width: 721, height: 320 },
  { width: 1280, height: 365 },
]) {
  test.describe(`FR-1 · полоса прокрутки, ${viewport.width} × ${viewport.height}`, () => {
    test.use({ viewport });

    test("полоса прокрутки действительно занимает место", async ({ page }) => {
      // Без этого остальные проверки файла ничего не доказывают.
      await page.goto("/");
      const scrollbar = await page.evaluate(() => {
        const probe = document.createElement("div");
        probe.style.cssText =
          "position:absolute;width:100px;height:50px;overflow:scroll";
        document.body.append(probe);
        const width = probe.offsetWidth - probe.clientWidth;
        probe.remove();
        return width;
      });
      expect(scrollbar).toBeGreaterThan(0);
    });

    test("колонка 168 px без горизонтального переполнения, логотип 25 × 26", async ({
      page,
    }) => {
      await page.goto("/");
      const nav = railNav(page);
      expect(await nav.evaluate((el: HTMLElement) => el.offsetWidth)).toBe(168);
      await expectNoHorizontalOverflow(nav);

      const brand = nav.getByRole("link", { name: "MemBox — лента" });
      const logo = brand.locator("i");
      expect(
        await logo.evaluate((el: HTMLElement) => [
          el.offsetWidth,
          el.offsetHeight,
        ]),
      ).toEqual([25, 26]);
      await expectFullyVisible(brand, noInsets);
    });

    test("каждый пункт меню с контуром фокуса виден со всех сторон", async ({
      page,
    }) => {
      await page.goto("/");
      await expectEveryItemFocusableAndVisible(page, noInsets);
      await expectNoHorizontalOverflow(railNav(page));
    });
  });
}

test.describe("FR-2 · низкое окно и безопасные области, обычные полосы", () => {
  const insets: Insets = { top: 0, right: 47, bottom: 21, left: 47 };
  test.use({ viewport: { width: 800, height: 360 } });

  test("Tab по меню: фокус и контур внутри безопасной области", async ({
    page,
  }) => {
    await emulateSafeArea(page, insets);
    await page.goto("/");
    const nav = railNav(page);
    expect(await nav.evaluate((el: HTMLElement) => el.offsetWidth)).toBe(
      168 + insets.left,
    );
    await expectNoHorizontalOverflow(nav);
    await expectEveryItemFocusableAndVisible(page, insets);
  });
});
