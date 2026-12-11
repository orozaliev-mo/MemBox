import { test, expect } from "@playwright/test";
test("страница получает состояние настоящего сервера", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "MemBox" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Сервер доступен");
});
