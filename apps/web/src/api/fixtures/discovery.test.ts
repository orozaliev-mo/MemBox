import { describe, expect, it } from "vitest";
import { schemaErrors } from "../../test/openapiSchema";
import { createApiClient } from "../client";
import { apiPath } from "../apiPath";
import { ApiError } from "../errors";
import { createFixtureTransport } from "./fixtureTransport";
import {
  fixtureDiscoveryPosts,
  fixtureProfile,
  fixtureProfilePosts,
  fixtureProfiles,
  fixtureSearch,
} from "./discovery";
import { fixtureCategories } from "./catalog";

const api = createApiClient({
  transport: createFixtureTransport({
    handlers: {
      "GET /search": fixtureSearch,
      "GET /profiles/:userId": fixtureProfile,
      "GET /profiles/:userId/posts": fixtureProfilePosts,
    },
  }),
});

interface Page {
  items: { id: string }[];
  nextCursor: string | null;
}

describe("MB-206: фикстуры поиска и профиля", () => {
  it("публикации и профили соответствуют схемам Post и Profile", () => {
    for (const post of fixtureDiscoveryPosts)
      expect(schemaErrors("Post", post)).toEqual([]);
    for (const profile of fixtureProfiles)
      expect(schemaErrors("Profile", { ...profile })).toEqual([]);
  });

  it("поиск: Posts по курсору до nextCursor=null, точный тег, один критерий", async () => {
    const search = (query: Record<string, string>) =>
      api.get<Page>(apiPath`/search`, { query });
    const first = await search({ q: "созвон" });
    expect(schemaErrors("Posts", first)).toEqual([]);
    expect(first.nextCursor).not.toBeNull();
    const second = await search({ q: "созвон", cursor: first.nextCursor! });
    expect(schemaErrors("Posts", second)).toEqual([]);
    expect(second.nextCursor).toBeNull();
    expect([...first.items, ...second.items]).toHaveLength(3);
    const tag = await search({ q: "#КОТнаСОЗВОНЕ" });
    expect(tag.items.map((p) => p.id)).toEqual([fixtureDiscoveryPosts[0]!.id]);
    const category = await search({
      categoryId: fixtureCategories.items[2]!.id,
    });
    expect(category.items).toHaveLength(1);
    expect(await search({ q: " " })).toEqual({ items: [], nextCursor: null });
    await expect(
      search({ q: "кот", categoryId: fixtureCategories.items[0]!.id }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("профиль: Profile без лишних полей, публикации по курсору, пустой, 404", async () => {
    const [author, , quiet] = fixtureProfiles;
    const profile = await api.get(apiPath`/profiles/${author.id}`);
    expect(profile).toEqual({ id: author.id, nickname: author.nickname });
    expect(schemaErrors("Profile", profile)).toEqual([]);
    const posts = await api.get<Page>(apiPath`/profiles/${author.id}/posts`);
    expect(schemaErrors("Posts", posts)).toEqual([]);
    expect(posts.nextCursor).not.toBeNull();
    expect(await api.get(apiPath`/profiles/${quiet.id}/posts`)).toEqual({
      items: [],
      nextCursor: null,
    });
    const missing = "00000000-0000-4000-8000-0000000000ff";
    const error = await api
      .get(apiPath`/profiles/${missing}`)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(404);
  });
});
