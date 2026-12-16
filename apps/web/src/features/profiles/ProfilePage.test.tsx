// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { fixturePostsPage } from "../../api/fixtures/discovery";
import { json, networkFailure } from "../../test/mockTransport";
import {
  POSTS,
  PROFILES,
  discoveryServer,
  queries,
  renderDiscovery,
} from "../search/renderDiscovery";

afterEach(cleanup);

const [author, , quiet] = PROFILES;
const own = POSTS.filter((p) => p.author.id === author.id);
const results = () =>
  within(screen.getByRole("region", { name: "Публикации" })).queryAllByRole(
    "article",
  );

describe("публичный профиль", () => {
  it("ник из GET /profiles/{id}, публикации по nextCursor до конца", async () => {
    const { calls } = await renderDiscovery(
      discoveryServer({
        profilePosts: (query) =>
          json(200, fixturePostsPage(own, query.get("cursor"))),
      }),
      `/profiles/${author.id}`,
    );
    await screen.findByRole("heading", { name: `@${author.nickname}` });
    await waitFor(() => expect(results()).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
    await waitFor(() => expect(results()).toHaveLength(3));
    expect(screen.queryByRole("button", { name: "Показать ещё" })).toBeNull();
    expect(queries(calls, `/profiles/${author.id}/posts`)).toEqual([
      {},
      { cursor: "from-2" },
    ]);
  });

  it("пустой профиль: ник и «Здесь пока нет публикаций»", async () => {
    await renderDiscovery(
      discoveryServer({
        profilePosts: () => json(200, { items: [], nextCursor: null }),
      }),
      `/profiles/${quiet.id}`,
    );
    await screen.findByRole("heading", { name: `@${quiet.nickname}` });
    await screen.findByText("Здесь пока нет публикаций.");
  });

  it("404 — «Профиль недоступен» без ника и публикаций", async () => {
    await renderDiscovery(
      discoveryServer({
        profile: () =>
          json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." }),
      }),
      `/profiles/${author.id}`,
    );
    await screen.findByText("Профиль недоступен");
    expect(
      screen.queryByRole("heading", { name: `@${author.nickname}` }),
    ).toBeNull();
    expect(screen.queryByRole("region", { name: "Публикации" })).toBeNull();
  });

  it("ошибка загрузки профиля — «Повторить»", async () => {
    await renderDiscovery(
      discoveryServer({
        profile: (() => {
          let n = 0;
          return () =>
            n++ === 0 ? networkFailure() : json(200, { ...author });
        })(),
      }),
      `/profiles/${author.id}`,
    );
    await screen.findByText("Не удалось загрузить профиль");
    fireEvent.click(
      within(
        screen.getByText("Не удалось загрузить профиль").parentElement!,
      ).getByRole("button", { name: "Повторить" }),
    );
    await screen.findByRole("heading", { name: `@${author.nickname}` });
  });
});
