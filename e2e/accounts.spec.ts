import { expect, test, type Page } from "@playwright/test";

// Настоящий API и БД: одна регистрация и два входа на прогон
// (лимиты API.md: 10 регистраций с IP и 10 входов на логин за 15 минут).
const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const email = `e2e-${id}@example.test`;
const password = "длинная фраза только для e2e";

async function openProfile(page: Page) {
  await page.getByRole("link", { name: "Мой профиль" }).click();
  await expect(
    page.getByRole("heading", { name: "Мой профиль" }),
  ).toBeVisible();
}

async function login(page: Page, secret: string) {
  await page.getByRole("link", { name: "Войти" }).click();
  await page.getByLabel("Почта").fill(email);
  await page.getByLabel("Пароль").fill(secret);
  await page.getByRole("button", { name: "Войти" }).click();
}

test("регистрация → выход → неверный пароль → вход той же почтой", async ({
  page,
}) => {
  await page.goto("/register");
  await page.getByLabel("Почта").fill(email);
  await page.getByLabel("Пароль").fill(password);
  await page.getByLabel("Ник").fill(`e2e ${id}`);
  await page.getByRole("button", { name: "Зарегистрироваться" }).click();
  // Новый участник без интересов: лента сначала предлагает выбор (ADR MB-205).
  await expect(page.getByRole("heading", { name: "Интересы" })).toBeVisible();
  await page.getByRole("button", { name: "Пропустить" }).click();
  await expect(page.getByRole("heading", { name: "Лента" })).toBeVisible();

  await openProfile(page);
  await page.getByRole("button", { name: "Выйти" }).click();
  await expect(page.getByRole("link", { name: "Войти" })).toBeVisible();

  await login(page, "неверная фраза для e2e");
  await expect(page.getByText("Неверная почта или пароль.")).toBeVisible();
  await expect(page.getByLabel("Почта")).toHaveValue(email);
  await openProfile(page);
  await expect(page.getByRole("link", { name: "Войти" })).toBeVisible();

  await login(page, password);
  // Пропуск сохранён на сервере (MB-104): сразу лента, без «Интересов».
  // Полная лента (не заглушка на время перехода): есть ServerStatus.
  await expect(page.getByRole("status")).toHaveText("Сервер доступен");
  await expect(page.getByRole("heading", { name: "Лента" })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  // После перезагрузки сессию подтверждает сервер.
  await page.goto("/profile");
  await expect(page.getByRole("button", { name: "Выйти" })).toBeVisible();
});
