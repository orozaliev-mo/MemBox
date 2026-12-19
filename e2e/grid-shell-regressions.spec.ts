import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  emulateSafeArea,
  expectEveryItemFocusableAndVisible,
  navItems,
  openEmptyFeed,
  railNav as nav,
  tabTo,
} from "./support/rail-geometry.js";

// MB-201: регрессии по замечаниям Code Review CR-1…CR-6 к PR №37.

type Box = { left: number; right: number; top: number; bottom: number };

async function box(locator: Locator): Promise<Box> {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  });
}

async function expectWithin(target: Box, area: Box) {
  expect(target.left).toBeGreaterThanOrEqual(area.left);
  expect(target.top).toBeGreaterThanOrEqual(area.top);
  expect(target.right).toBeLessThanOrEqual(area.right);
  expect(target.bottom).toBeLessThanOrEqual(area.bottom);
}

test.describe("CR-1 · низкое окно компьютера 800 × 260", () => {
  test.use({ viewport: { width: 800, height: 260 } });

  test("каждый пункт бокового меню достижим с клавиатуры и виден целиком", async ({
    page,
  }) => {
    await page.goto("/");
    for (const name of navItems) {
      const link = nav(page).getByRole("link", { name, exact: true });
      await tabTo(page, link);
      await expect(link).toBeFocused();
      await expect(link).toBeInViewport({ ratio: 1 });
      // Контур фокуса (3 px + отступ 2 px) тоже виден целиком.
      const ring = await link.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const extent =
          parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
        return {
          extent,
          top: r.top - extent,
          bottom: r.bottom + extent,
          viewport: window.innerHeight,
        };
      });
      expect(ring.extent).toBe(5);
      expect(ring.top).toBeGreaterThanOrEqual(0);
      expect(ring.bottom).toBeLessThanOrEqual(ring.viewport);
    }
  });
});

test.describe("CR-2 · логотип в боковой колонке", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("иконка 25 × 26 px, надпись помещается в колонку 168 px", async ({
    page,
  }) => {
    await page.goto("/");
    const brand = page.getByRole("link", { name: "MemBox — лента" });
    const geometry = await brand.evaluate((link) => {
      const logo = link.querySelector("i") as HTMLElement;
      const rail = link.parentElement as HTMLElement;
      const railStyle = getComputedStyle(rail);
      return {
        logoWidth: logo.offsetWidth,
        logoHeight: logo.offsetHeight,
        overflow: link.scrollWidth - link.clientWidth,
        brandRight: link.getBoundingClientRect().right,
        railContentRight:
          rail.getBoundingClientRect().right -
          parseFloat(railStyle.paddingRight) -
          parseFloat(railStyle.borderRightWidth),
        railWidth: rail.getBoundingClientRect().width,
        fontSize: getComputedStyle(link).fontSize,
      };
    });
    expect(geometry.logoWidth).toBe(25);
    expect(geometry.logoHeight).toBe(26);
    expect(geometry.overflow).toBe(0);
    expect(geometry.brandRight).toBeLessThanOrEqual(geometry.railContentRight);
    expect(geometry.railWidth).toBe(168);
    expect(geometry.fontSize).toBe("26px");
  });

  test("иконка не сжимается, даже если надпись шире запасного шрифта", async ({
    page,
  }) => {
    // Шрифт Segoe UI шире запасного: имитируем это межбуквенным интервалом.
    await page.goto("/");
    const brand = page.getByRole("link", { name: "MemBox — лента" });
    await brand.evaluate((link) => (link.style.letterSpacing = "6px"));
    const logoWidth = await brand.evaluate(
      (link) => (link.querySelector("i") as HTMLElement).offsetWidth,
    );
    expect(logoWidth).toBe(25);
  });
});

test.describe("CR-3 · безопасные области экрана", () => {
  const cases = [
    {
      name: "смартфон в портретной ориентации 390 × 844",
      viewport: { width: 390, height: 844 },
      insets: { top: 47, right: 0, bottom: 34, left: 0 },
    },
    {
      name: "смартфон в альбомной ориентации 700 × 360",
      viewport: { width: 700, height: 360 },
      insets: { top: 0, right: 44, bottom: 21, left: 44 },
    },
    {
      name: "альбомная ориентация с боковой колонкой 844 × 390",
      viewport: { width: 844, height: 390 },
      insets: { top: 0, right: 47, bottom: 21, left: 47 },
    },
  ];

  for (const { name, viewport, insets } of cases) {
    test(name, async ({ page }) => {
      await page.setViewportSize(viewport);
      await emulateSafeArea(page, insets);
      await openEmptyFeed(page);
      await expect(page.getByRole("status")).toHaveText("Сервер доступен");
      const safe: Box = {
        left: insets.left,
        top: insets.top,
        right: viewport.width - insets.right,
        bottom: viewport.height - insets.bottom,
      };

      // Ссылка «К содержимому» после первого Tab.
      const skip = page.getByRole("link", { name: "К содержимому" });
      await page.keyboard.press("Tab");
      await expect(skip).toBeFocused();
      await expectWithin(await box(skip), safe);

      // Шапка: логотип (если виден) и кнопка темы.
      const brand = page.getByRole("link", { name: "MemBox — лента" });
      await expectWithin(await box(brand), safe);
      const toggle = page.getByRole("button", { name: "Включить тёмную тему" });
      await expectWithin(await box(toggle), safe);

      // Основное содержимое.
      const heading = page.getByRole("heading", { level: 1, name: "Лента" });
      await expectWithin(await box(heading), safe);
      await expectWithin(await box(page.getByRole("status")), safe);

      // Навигация: каждый пункт внутри безопасной области, когда он в фокусе.
      for (const item of navItems) {
        const link = nav(page).getByRole("link", { name: item, exact: true });
        await link.focus();
        await expectWithin(await box(link), safe);
      }

      // Последняя строка содержимого не уходит под нижнюю панель при прокрутке до конца.
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const panelTop = (await box(nav(page))).top;
      const statusBottom = (await box(page.getByRole("status"))).bottom;
      if (viewport.width <= 720)
        expect(statusBottom).toBeLessThanOrEqual(panelTop);

      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
    });
  }
});

test.describe("CR-4 · позиция прокрутки при «Назад» и «Вперёд»", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  /** Позиция не сбрасывается в следующих кадрах после восстановления. */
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

  const scrollY = (page: Page) =>
    page.evaluate(() => Math.round(window.scrollY));

  test("на стабильном содержимом браузер возвращает реальные координаты", async ({
    page,
  }) => {
    await page.goto("/");
    // Стабильная высота страниц на время теста: содержимое не подгружается.
    await page.addStyleTag({ content: "main { min-height: 4000px; }" });
    await page.evaluate(() => window.scrollTo(0, 1200));
    await expect.poll(() => scrollY(page)).toBe(1200);

    await nav(page).getByRole("link", { name: "Поиск", exact: true }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Поиск" }),
    ).toBeVisible();
    await expect.poll(() => scrollY(page)).toBe(0);
    await page.evaluate(() => window.scrollTo(0, 700));
    await expect.poll(() => scrollY(page)).toBe(700);

    // Фокус на пункте меню: при POP оболочка не должна переносить его в <main>.
    const collections = nav(page).getByRole("link", {
      name: "Коллекции",
      exact: true,
    });
    await collections.focus();

    await page.goBack();
    await expect(
      page.getByRole("heading", { level: 1, name: "Лента" }),
    ).toBeVisible();
    await expect.poll(() => scrollY(page)).toBe(1200);
    await expectStable(page, 1200);
    await expect(collections).toBeFocused();

    await page.goForward();
    await expect(
      page.getByRole("heading", { level: 1, name: "Поиск" }),
    ).toBeVisible();
    await expect.poll(() => scrollY(page)).toBe(700);
    await expectStable(page, 700);
    await expect(collections).toBeFocused();
  });
});

test.describe("CR-5 · адрес с завершающим слешем", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const [path, item, title] of [
    ["/search/", "Поиск", "Поиск"],
    ["/collections/", "Коллекции", "Коллекции"],
    ["/profile/", "Мой профиль", "Мой профиль"],
  ] as const) {
    test(`${path} отмечает «${item}» активным`, async ({ page }) => {
      await page.goto(path);
      await expect(
        page.getByRole("heading", { level: 1, name: title }),
      ).toBeVisible();
      await expect(
        nav(page).getByRole("link", { name: item, exact: true }),
      ).toHaveAttribute("aria-current", "page");
    });
  }

  test("параметры запроса и фрагмент сохраняются", async ({ page }) => {
    await page.goto("/search/?q=%23%D0%BA%D0%BE%D1%82&page=2#results");
    await expect(
      nav(page).getByRole("link", { name: "Поиск", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    expect(new URL(page.url()).pathname).toBe("/search/");
    expect(new URL(page.url()).search).toBe("?q=%23%D0%BA%D0%BE%D1%82&page=2");
    expect(new URL(page.url()).hash).toBe("#results");
  });
});

test.describe("CR-6 · всё содержимое внутри семантических областей", () => {
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    test(`ширина ${viewport.width}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/");
      await expect(page.getByRole("status")).toHaveText("Сервер доступен");
      // Правило region axe-core: видимый текст должен лежать в landmark.
      // Ссылка «К содержимому» — допустимое исключение axe для skip-ссылок.
      const outside = await page.evaluate(() => {
        const landmarks =
          "header, nav, main, aside, footer, [role=banner], [role=navigation], [role=main], [role=complementary], [role=contentinfo], [role=region]";
        const walker = document.createTreeWalker(
          document.body,
          NodeFilter.SHOW_TEXT,
        );
        const found: string[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const parent = node.parentElement;
          if (!node.textContent?.trim() || !parent?.checkVisibility()) continue;
          if (parent.closest('a[href="#main"]')) continue;
          if (!parent.closest(landmarks)) found.push(node.textContent.trim());
        }
        return found;
      });
      expect(outside).toEqual([]);
    });
  }
});

test.describe("FR-2 · низкое окно и безопасные области", () => {
  const insets = { top: 0, right: 47, bottom: 21, left: 47 };
  test.use({ viewport: { width: 800, height: 360 } });

  test("Tab по меню: фокус и контур внутри безопасной области", async ({
    page,
  }) => {
    await emulateSafeArea(page, insets);
    await page.goto("/");
    await expectEveryItemFocusableAndVisible(page, insets);
  });
});

test.describe("FR-1 · пункты меню по макету в обычном окне", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("левый край 15 px, ширина по содержимому колонки 137 px", async ({
    page,
  }) => {
    await page.goto("/");
    for (const name of navItems) {
      const link = nav(page).getByRole("link", { name, exact: true });
      const r = await link.evaluate((el) =>
        el.getBoundingClientRect().toJSON(),
      );
      expect(r.left).toBe(15);
      expect(r.right).toBeLessThanOrEqual(167);
      // Короткие подписи помещаются: пункт ровно по ширине колонки из макета.
      // Длинные в запасном шрифте могут занять правое поле колонки.
      if (name === "Лента" || name === "Поиск") expect(r.width).toBe(137);
      else expect(r.width).toBeGreaterThanOrEqual(137);
    }
  });
});
