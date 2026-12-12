import { expect, test } from "@playwright/test";

test("API из исходников отвечает на запрос проверки состояния", async ({
  request,
}) => {
  const response = await request.get("http://127.0.0.1:4181/api/health");
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: "ok" });
});
