import { expect, test, type Page } from "@playwright/test";

// MB-208 на настоящем API (MB-406, MB-407, MB-408): лайк, сохранение и
// коллекции с проверкой после перезагрузки. Мем — первая карточка ленты
// из набора MB-405 (db:test:seed), без привязки к ID. Одна регистрация на
// тест (лимит API.md: 10 с IP за 15 минут). Новый участник в конце
// снимает свои отметки.
const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** Регистрирует участника и открывает первый мем ленты. Возвращает его путь. */
async function openFirstPost(page: Page, name: string) {
  await page.goto("/register");
  await page.getByLabel("Почта").fill(`e2e-${name}-${id}@example.test`);
  await page.getByLabel("Пароль").fill("длинная фраза только для e2e");
  await page.getByLabel("Ник").fill(`${name} ${id}`);
  await page.getByRole("button", { name: "Зарегистрироваться" }).click();
  await page.getByRole("button", { name: "Пропустить" }).click();

  await page
    .getByRole("feed")
    .getByRole("article")
    .first()
    .getByRole("link")
    .first()
    .click();
  await expect(page).toHaveURL(/\/posts\/[0-9a-f-]{36}$/);
  // Адрес меняется раньше содержимого, а в ленте такие же кнопки.
  await expect(page.getByRole("feed")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Просмотр мема" }),
  ).toBeVisible();
  return new URL(page.url()).pathname;
}

test("лайк, сохранение и снятие сохранения переживают перезагрузку", async ({
  page,
}) => {
  const postPath = await openFirstPost(page, "library");
  const like = page.getByRole("button", { name: "Нравится" });
  const save = page.getByRole("button", { name: "Сохранить мем" });
  await expect(like).toHaveAttribute("aria-pressed", "false");
  await expect(save).toHaveAttribute("aria-pressed", "false");

  await like.click();
  await save.click();
  await expect(page.getByText("Мем сохранён.")).toBeVisible();
  await page.reload();
  await expect(like).toHaveAttribute("aria-pressed", "true");
  await expect(save).toHaveAttribute("aria-pressed", "true");

  await page.goto("/collections");
  const saved = page.getByRole("region", { name: "Сохранённое" });
  // Одна карточка: ссылка на мем, автор и кнопки (MB-208).
  await expect(saved.getByRole("article")).toHaveCount(1);
  await expect(saved.locator(`a[href="${postPath}"]`)).toHaveCount(1);

  // Снятие сохранения — с подтверждением; лайк от него не зависит.
  await page.goto(postPath);
  await save.click();
  const dialog = page.getByRole("dialog", { name: "Убрать из сохранённого?" });
  await dialog.getByRole("button", { name: "Убрать" }).click();
  await expect(page.getByText("Убрано из сохранённого.")).toBeVisible();
  await page.reload();
  await expect(save).toHaveAttribute("aria-pressed", "false");
  await expect(like).toHaveAttribute("aria-pressed", "true");

  await page.goto("/collections");
  await expect(
    page
      .getByRole("region", { name: "Сохранённое" })
      .getByText("Сохранённых мемов пока нет."),
  ).toBeVisible();

  await page.goto(postPath);
  await like.click();
  await expect(like).toHaveAttribute("aria-pressed", "false");
  await page.reload();
  await expect(like).toHaveAttribute("aria-pressed", "false");
  await expect(save).toHaveAttribute("aria-pressed", "false");
});

test("коллекция: создание, состав и удаление, мем остаётся в сохранённом", async ({
  page,
}) => {
  const postPath = await openFirstPost(page, "albums");
  const save = page.getByRole("button", { name: "Сохранить мем" });
  await save.click();
  await expect(page.getByText("Мем сохранён.")).toBeVisible();

  const name = "Для созвонов";
  const albums = page.getByRole("region", { name: "Мои коллекции" });
  const album = albums.getByRole("link", { name });
  const saved = page
    .getByRole("region", { name: "Сохранённое" })
    .locator(`a[href="${postPath}"]`);
  const member = page.locator("main").locator(`a[href="${postPath}"]`);
  const noMembers = page.getByText("В этой коллекции пока нет мемов.");

  // Отметка в диалоге «Выбрать коллекции» на странице мема.
  async function setMember(on: boolean) {
    await page.goto(postPath);
    await page.getByRole("button", { name: "Выбрать коллекции" }).click();
    const dialog = page.getByRole("dialog", { name: "Выбрать коллекции" });
    const box = dialog.getByRole("checkbox", { name });
    await expect(box).toBeChecked({ checked: !on });
    await box.setChecked(on);
    await dialog.getByRole("button", { name: "Готово" }).click();
    await expect(page.getByText("Коллекции обновлены.")).toBeVisible();
  }

  await page.goto("/collections");
  await albums.getByLabel("Название коллекции").fill(name);
  await albums.getByRole("button", { name: "Создать коллекцию" }).click();
  await expect(album).toContainText("0 мемов");
  await page.reload();
  await expect(album).toContainText("0 мемов");
  await album.click();
  await expect(page).toHaveURL(/\/collections\/[0-9a-f-]{36}$/);
  const albumPath = new URL(page.url()).pathname;
  await expect(noMembers).toBeVisible();

  await setMember(true);
  await page.goto(albumPath);
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(member).toHaveCount(1);
  await page.reload();
  await expect(member).toHaveCount(1);

  // Снятие из коллекции не убирает мем из сохранённого.
  await setMember(false);
  await page.goto(albumPath);
  await expect(noMembers).toBeVisible();
  await page.goto("/collections");
  await expect(album).toContainText("0 мемов");
  await expect(saved).toHaveCount(1);

  // Удаляем непустую коллекцию: мем остаётся в библиотеке.
  await setMember(true);
  await page.goto(albumPath);
  await expect(member).toHaveCount(1);
  await page.getByRole("button", { name: "Удалить коллекцию" }).click();
  await page
    .getByRole("dialog", { name: "Удалить коллекцию?" })
    .getByRole("button", { name: "Удалить", exact: true })
    .click();
  await expect(page).toHaveURL(/\/collections$/);
  await page.reload();
  await expect(albums.getByText("Коллекций пока нет.")).toBeVisible();
  await expect(saved).toHaveCount(1);
  await page.goto(albumPath);
  await expect(
    page.getByRole("heading", { name: "Коллекция недоступна" }),
  ).toBeVisible();

  await page.goto(postPath);
  await expect(save).toHaveAttribute("aria-pressed", "true");
  await save.click();
  await page
    .getByRole("dialog", { name: "Убрать из сохранённого?" })
    .getByRole("button", { name: "Убрать" })
    .click();
  await expect(page.getByText("Убрано из сохранённого.")).toBeVisible();
});
