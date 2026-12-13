// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ServerStatus } from "./ServerStatus";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderStatus() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ServerStatus />
    </QueryClientProvider>,
  );
}

it("показывает успешный ответ API", async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ status: "ok" }));
  vi.stubGlobal("fetch", fetchMock);
  renderStatus();
  expect(await screen.findByText("Сервер доступен")).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledWith("/api/health");
});

it("при ошибке предлагает повторить запрос", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockResolvedValueOnce(Response.json({ status: "ok" }));
  vi.stubGlobal("fetch", fetchMock);
  renderStatus();
  expect(await screen.findByText("Сервер недоступен")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByText("Сервер доступен")).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
