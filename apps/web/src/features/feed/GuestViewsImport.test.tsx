// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ApiProvider } from "../../api/ApiProvider";
import { SessionScope } from "../../api/SessionScope";
import {
  empty,
  guestSession,
  json,
  memberSession,
  networkFailure,
  type TransportCall,
} from "../../test/mockTransport";
import { MemoryRouter } from "react-router";
import { createTestApi } from "../../test/testApi";
import { GuestViewsImport } from "./GuestViewsImport";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const A = "00000000-0000-4000-8000-0000000000aa";
const B = "00000000-0000-4000-8000-0000000000bb";
const ids = (n: number, from = 0) =>
  Array.from(
    { length: n },
    (_, i) => `00000000-0000-4000-8000-${String(from + i).padStart(12, "0")}`,
  );
const store = () =>
  JSON.parse(localStorage.getItem("membox.views") ?? "null") as {
    guest: string[];
    members: Record<string, string[]>;
  } | null;
const setStore = (value: object) =>
  localStorage.setItem("membox.views", JSON.stringify(value));
const viewBodies = (calls: TransportCall[]) =>
  calls
    .filter((c) => c.method === "POST" && c.url === "/api/views")
    .map((c) => JSON.parse(c.body as string) as Record<string, unknown>);
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));

function renderImport(
  session: () => object,
  views: (attempt: number) => Response | Error = () => empty(204),
) {
  let n = 0;
  const testApi = createTestApi((call) => {
    if (call.url === "/api/session") return json(200, session());
    if (call.method === "POST" && call.url === "/api/views") return views(n++);
    return json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." });
  });
  render(
    <ApiProvider client={testApi.api}>
      <MemoryRouter>
        <SessionScope>
          <GuestViewsImport />
        </SessionScope>
      </MemoryRouter>
    </ApiProvider>,
  );
  return testApi;
}

describe("импорт гостевых просмотров после входа", () => {
  it("без runId пакетами по 100; очищаются только подтверждённые ID", async () => {
    const stored = ids(150);
    setStore({ guest: stored, members: {} });
    const { calls } = renderImport(
      () => memberSession("t", A),
      (attempt) => (attempt === 0 ? empty(204) : networkFailure()),
    );
    await waitFor(() => expect(viewBodies(calls)).toHaveLength(2));
    await settle();
    expect(viewBodies(calls)).toEqual([
      { postIds: stored.slice(0, 100) },
      { postIds: stored.slice(100) },
    ]);
    expect(store()).toEqual({ guest: [], members: { [A]: stored.slice(100) } });
  });

  it("гость ничего не импортирует", async () => {
    setStore({ guest: ids(3), members: {} });
    const { calls } = renderImport(() => guestSession());
    await settle();
    expect(viewBodies(calls)).toEqual([]);
    expect(store()!.guest).toEqual(ids(3));
  });

  it("список, закреплённый за A, не уходит в аккаунт B; B получает только свой гостевой", async () => {
    setStore({ guest: ids(1, 500), members: { [A]: ids(2) } });
    const { calls } = renderImport(() => memberSession("t", B));
    await waitFor(() => expect(viewBodies(calls)).toHaveLength(1));
    await settle();
    expect(viewBodies(calls)).toEqual([{ postIds: ids(1, 500) }]);
    expect(store()).toEqual({ guest: [], members: { [A]: ids(2) } });
  });

  it("повторный вход A после сбоя отправляет его остаток", async () => {
    setStore({ guest: [], members: { [A]: ids(2) } });
    const { calls } = renderImport(() => memberSession("t", A));
    await waitFor(() => expect(viewBodies(calls)).toHaveLength(1));
    await settle();
    expect(viewBodies(calls)).toEqual([{ postIds: ids(2) }]);
    expect(store()).toEqual({ guest: [], members: {} });
  });
});
