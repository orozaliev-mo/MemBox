import { expect, test } from "@playwright/test";

// MB-208 на настоящем API (MB-406, MB-407): лайк, сохранение и снятие
// сохранения с проверкой после перезагрузки. Мем — первая карточка ленты
// из набора MB-405 (db:test:seed), без привязки к ID. Одна регистрация на
// прогон (лимит API.md: 10 с IP за 15 минут). Новый участник в конце
// снимает свои отметки. Запись коллекций — после MB-408.
const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

test("лайк, сохранение и снятие сохранения переживают перезагрузку", async ({
  page,
}) => {
  await page.goto("/register");
  await page.getByLabel("Почта").fill(`e2e-library-${id}@example.test`);
  await page.getByLabel("Пароль").fill("длинная фраза только для e2e");
  await page.getByLabel("Ник").fill(`library ${id}`);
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
  // URL меняется раньше, чем React убирает карточки с такими же кнопками.
  await expect(page.getByRole("feed")).toHaveCount(0);
  const postPath = new URL(page.url()).pathname;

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
