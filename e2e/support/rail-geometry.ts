import { expect, test, type Locator, type Page } from "@playwright/test";

// MB-201: общие проверки геометрии боковой колонки (FR-1, FR-2).
// Файл не оканчивается на .spec.ts, поэтому Playwright не запускает его как тест.

export type Insets = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};

export const navItems = ["Лента", "Поиск", "Коллекции", "Мой профиль"];

// Фиксируем короткое содержимое для замеров оболочки в пределах одного экрана.
// Полная лента с подгрузкой проверяется через API в feed.spec.ts.
export async function openEmptyFeed(page: Page) {
  await page.route("**/api/feeds/*/pages/0", (route) =>
    route.fulfill({
      json: { pageNo: 0, nextPage: 1, items: [], tail: "catalog_empty" },
    }),
  );
  await page.goto("/");
  await expect(page.getByText("Мемов пока нет")).toBeVisible();
}

export const railNav = (page: Page) =>
  page.getByRole("navigation", { name: "Основная навигация" });

/** Ненулевые безопасные области через протокол DevTools Chromium. */
export async function emulateSafeArea(page: Page, insets: Insets) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
}

/**
 * Меню идёт после main. Лента может наполниться уже во время обхода;
 * на карточке — ссылки и кнопки (MB-208), каждая — остановка Tab.
 */
export async function tabTo(page: Page, target: Locator) {
  const shellLimit = 20;
  let limit = shellLimit;
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((el) => el === document.activeElement)) return;
    if (i + 1 === shellLimit)
      limit += await page.getByRole("feed").locator("a[href], button").count();
  }
  throw new Error("Элемент не получил фокус с клавиатуры");
}

/**
 * Ни nav, ни один элемент внутри не прокручивается по горизонтали:
 * содержимое помещается в клиентскую ширину с учётом полосы прокрутки.
 */
export async function expectNoHorizontalOverflow(nav: Locator) {
  const overflowing = await nav.evaluate((root) =>
    [root, ...root.querySelectorAll("*")]
      .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth)
      .map((el) => ({
        element:
          el.getAttribute("aria-label") ?? el.textContent?.trim() ?? el.tagName,
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
      })),
  );
  expect(overflowing).toEqual([]);
}

/**
 * Видимая область элемента: окно без безопасных областей, пересечённое
 * с клиентской областью (без рамок и полос прокрутки) каждого предка,
 * который обрезает содержимое.
 */
export async function visibleBox(target: Locator, insets: Insets, extent = 0) {
  return target.evaluate(
    (el, { insets, extent }) => {
      const r = el.getBoundingClientRect();
      const area = {
        left: insets.left,
        top: insets.top,
        right: window.innerWidth - insets.right,
        bottom: window.innerHeight - insets.bottom,
      };
      for (let p = el.parentElement; p; p = p.parentElement) {
        const style = getComputedStyle(p);
        if (style.overflowX === "visible" && style.overflowY === "visible")
          continue;
        const pr = p.getBoundingClientRect();
        const left = pr.left + p.clientLeft;
        const top = pr.top + p.clientTop;
        area.left = Math.max(area.left, left);
        area.top = Math.max(area.top, top);
        area.right = Math.min(area.right, left + p.clientWidth);
        area.bottom = Math.min(area.bottom, top + p.clientHeight);
      }
      return {
        box: {
          left: r.left - extent,
          top: r.top - extent,
          right: r.right + extent,
          bottom: r.bottom + extent,
        },
        area,
      };
    },
    { insets, extent },
  );
}

/** Прямоугольник элемента (с запасом extent со всех сторон) виден целиком. */
export async function expectFullyVisible(
  target: Locator,
  insets: Insets,
  extent = 0,
) {
  const { box, area } = await visibleBox(target, insets, extent);
  // Допуск в полпикселя: координаты дробные, а прокрутка целочисленная.
  const tolerance = 0.5;
  expect(box.left, "левая сторона").toBeGreaterThanOrEqual(
    area.left - tolerance,
  );
  expect(box.top, "верхняя сторона").toBeGreaterThanOrEqual(
    area.top - tolerance,
  );
  expect(box.right, "правая сторона").toBeLessThanOrEqual(
    area.right + tolerance,
  );
  expect(box.bottom, "нижняя сторона").toBeLessThanOrEqual(
    area.bottom + tolerance,
  );
}

/** Ширина контура фокуса за границей элемента: толщина + отступ. */
export async function focusRingExtent(target: Locator) {
  return target.evaluate((el) => {
    const style = getComputedStyle(el);
    return parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
  });
}

/**
 * Последовательно проходит меню клавишей Tab и проверяет, что каждый пункт
 * в фокусе и все четыре стороны его контура видны внутри безопасной области
 * и не обрезаны колонкой или списком.
 */
export async function expectEveryItemFocusableAndVisible(
  page: Page,
  insets: Insets,
) {
  for (const name of navItems) {
    const link = railNav(page).getByRole("link", { name, exact: true });
    await tabTo(page, link);
    await expect(link).toBeFocused();
    const extent = await focusRingExtent(link);
    expect(extent).toBe(5);
    await test.step(`контур «${name}» виден со всех сторон`, () =>
      expectFullyVisible(link, insets, extent));
  }
}
