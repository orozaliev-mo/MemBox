// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixturePost } from "../../api/fixtures/catalog";
import {
  empty,
  json,
  networkFailure,
  type TransportCall,
} from "../../test/mockTransport";
import { deferred, type } from "../accounts/renderAccounts";
import {
  OWN,
  click,
  isRoute,
  openDialog,
  renderPosts,
  server,
  settle,
} from "./renderPosts";

const stubbed: string[] = [];
function stub(target: object, key: string, value: unknown) {
  Object.defineProperty(target, key, {
    value,
    configurable: true,
    writable: true,
  });
  stubbed.push(key);
}
afterEach(() => {
  cleanup();
  for (const key of stubbed.splice(0))
    delete (key === "matchMedia" ? window : navigator)[key as never];
});

const OWN_URL = `/api/posts/${OWN.id}`;
const puts = (calls: TransportCall[]) =>
  calls.filter((c) => isRoute(c, `PUT ${OWN_URL}/metadata`));

async function openPost(id: string, respond = server()) {
  const view = renderPosts(`/posts/${id}`, respond);
  await screen.findByRole("heading", { name: "Просмотр мема" });
  return view;
}

describe("страница мема", () => {
  it("гость: изображение с размерами, автор, подпись, категории, теги, дата; без блока автора", async () => {
    await openPost(
      fixturePost.id,
      server({
        member: false,
        routes: {
          [`GET /api/posts/${fixturePost.id}`]: () => json(200, fixturePost),
        },
      }),
    );
    const image = (await screen.findByRole("img")) as HTMLImageElement;
    expect(image.getAttribute("src")).toBe(fixturePost.image.url);
    expect(image.getAttribute("width")).toBe("720");
    expect(image.getAttribute("height")).toBe("960");
    expect(
      screen.getByRole("link", { name: "@kotofey" }).getAttribute("href"),
    ).toBe(`/profiles/${fixturePost.author.id}`);
    screen.getByRole("heading", { name: "Кот на созвоне" });
    screen.getByText("Работа");
    screen.getByText("#созвон");
    expect(
      screen.getByText("11 декабря 2026 г.").getAttribute("datetime"),
    ).toBe(fixturePost.publishedAt);
    expect(screen.queryByText("Источник")).toBeNull();
    expect(screen.queryByRole("button", { name: "Изменить" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Удалить" })).toBeNull();
  });

  it("404: «Публикация недоступна» и ссылка в ленту, без изображения и подробностей", async () => {
    await openPost("00000000-0000-4000-8000-00000000dead");
    await screen.findByText("Публикация недоступна");
    expect(
      screen
        .getByRole("link", { name: "Перейти в ленту" })
        .getAttribute("href"),
    ).toBe("/");
    expect(screen.queryByRole("img")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Поделиться ссылкой" }),
    ).toBeNull();
  });

  it("автор: источник и основание из owner.metadata, «Изменить» и «Удалить»", async () => {
    await openPost(OWN.id);
    await screen.findByText("Архив автора");
    screen.getByText("Разрешение автора");
    screen.getByRole("button", { name: "Изменить" });
    screen.getByRole("button", { name: "Удалить" });
  });
});

describe("поделиться", () => {
  it("компьютер: ссылка в буфере, «Ссылка скопирована»", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    stub(navigator, "clipboard", { writeText });
    await openPost(OWN.id);
    await screen.findByRole("button", { name: "Поделиться ссылкой" });
    click("Поделиться ссылкой");
    await screen.findByText("Ссылка скопирована");
    expect(writeText).toHaveBeenCalledWith(
      `${location.origin}${OWN.sharePath}`,
    );
  });

  it("смартфон: системное меню, отмена (AbortError) — без сообщений и диалога", async () => {
    stub(window, "matchMedia", () => ({ matches: true }));
    const share = vi.fn(() =>
      Promise.reject(new DOMException("", "AbortError")),
    );
    stub(navigator, "share", share);
    await openPost(OWN.id);
    await screen.findByRole("button", { name: "Поделиться ссылкой" });
    click("Поделиться ссылкой");
    await act(settle);
    expect(share).toHaveBeenCalledWith({
      url: `${location.origin}${OWN.sharePath}`,
    });
    expect(openDialog()).toBeNull();
    expect(screen.queryByText("Ссылка скопирована")).toBeNull();
  });

  it("буфер недоступен: диалог с адресом для ручного копирования", async () => {
    stub(navigator, "clipboard", {
      writeText: () => Promise.reject(new Error("denied")),
    });
    await openPost(OWN.id);
    await screen.findByRole("button", { name: "Поделиться ссылкой" });
    click("Поделиться ссылкой");
    await screen.findByRole("heading", { name: "Ссылка на мем" });
    expect(
      (screen.getByLabelText("Скопируйте адрес") as HTMLInputElement).value,
    ).toBe(`${location.origin}${OWN.sharePath}`);
  });
});

describe("правка метаданных", () => {
  it("200: PUT с полным набором полей и revision, страница обновлена", async () => {
    const updated = {
      ...OWN,
      caption: "Новая подпись",
      owner: {
        ...OWN.owner,
        revision: 2,
        metadata: { ...OWN.owner.metadata, caption: "Новая подпись" },
      },
    };
    const { calls } = await openPost(
      OWN.id,
      server({
        routes: { [`PUT ${OWN_URL}/metadata`]: () => json(200, updated) },
      }),
    );
    await screen.findByRole("button", { name: "Изменить" });
    click("Изменить");
    await screen.findByRole("heading", { name: "Изменить публикацию" });
    type("Подпись", "Новая подпись");
    click("Сохранить");
    await screen.findByRole("heading", { name: "Новая подпись" });
    expect(openDialog()).toBeNull();
    expect(JSON.parse(String(puts(calls)[0]!.body))).toEqual({
      revision: 1,
      metadata: { ...OWN.owner.metadata, caption: "Новая подпись" },
    });
  });

  it("409: актуальная публикация, правки пользователя сохранены, снятый тег не возвращается, повтор по выбору", async () => {
    // Открыто: подпись «A», теги «созвон кот». На сервере: подпись «B», тег «кот» снят модератором.
    const opened = {
      ...OWN,
      owner: {
        ...OWN.owner,
        metadata: {
          ...OWN.owner.metadata,
          caption: "A",
          tags: ["созвон", "кот"],
        },
      },
    };
    const fresh = {
      ...OWN,
      caption: "B",
      tags: ["созвон"],
      owner: {
        ...OWN.owner,
        revision: 2,
        metadata: { ...OWN.owner.metadata, caption: "B", tags: ["созвон"] },
      },
    };
    let conflicted = false;
    const { calls } = await openPost(
      OWN.id,
      server({
        routes: {
          [`GET ${OWN_URL}`]: () => json(200, conflicted ? fresh : opened),
          [`PUT ${OWN_URL}/metadata`]: (call) =>
            JSON.parse(String(call.body)).revision === 1
              ? ((conflicted = true),
                json(409, { code: "CONFLICT", message: "" }))
              : json(200, fresh),
        },
      }),
    );
    await screen.findByRole("button", { name: "Изменить" });
    click("Изменить");
    await screen.findByRole("heading", { name: "Изменить публикацию" });
    type("Подпись", "C");
    fireEvent.change(within(openDialog()!).getByLabelText("Хэштеги"), {
      target: { value: "созвон кот пятница" },
    });
    click("Сохранить");
    await screen.findByText(/Публикация изменилась/);
    expect((screen.getByLabelText("Подпись") as HTMLInputElement).value).toBe(
      "C",
    );
    expect(
      (within(openDialog()!).getByLabelText("Хэштеги") as HTMLInputElement)
        .value,
    ).toBe("созвон пятница");
    await act(settle);
    expect(puts(calls)).toHaveLength(1);
    // После 409 — ровно одно чтение актуальной публикации.
    const firstPut = calls.indexOf(puts(calls)[0]!);
    expect(
      calls.slice(firstPut).filter((c) => isRoute(c, `GET ${OWN_URL}`)),
    ).toHaveLength(1);
    click("Сохранить");
    await waitFor(() => expect(puts(calls)).toHaveLength(2));
    expect(JSON.parse(String(puts(calls)[1]!.body))).toMatchObject({
      revision: 2,
      metadata: { caption: "C", tags: ["созвон", "пятница"] },
    });
  });

  it("P1: ввод во время PUT не теряется при слиянии после 409", async () => {
    const put = deferred<Response>();
    let conflicted = false;
    await openPost(
      OWN.id,
      server({
        routes: {
          [`GET ${OWN_URL}`]: () =>
            json(
              200,
              conflicted
                ? { ...OWN, owner: { ...OWN.owner, revision: 2 } }
                : OWN,
            ),
          [`PUT ${OWN_URL}/metadata`]: () => put.promise,
        },
      }),
    );
    await screen.findByRole("button", { name: "Изменить" });
    click("Изменить");
    await screen.findByRole("heading", { name: "Изменить публикацию" });
    type("Подпись", "A");
    click("Сохранить");
    type("Подпись", "AB");
    conflicted = true;
    await act(async () =>
      put.resolve(json(409, { code: "CONFLICT", message: "" })),
    );
    await screen.findByText(/Публикация изменилась/);
    expect((screen.getByLabelText("Подпись") as HTMLInputElement).value).toBe(
      "AB",
    );
  });

  it("P3: 409 без смены revision — снятый тег: сообщение у «Хэштеги», без автоповтора", async () => {
    const { calls } = await openPost(
      OWN.id,
      server({
        routes: {
          [`PUT ${OWN_URL}/metadata`]: () =>
            json(409, { code: "CONFLICT", message: "" }),
        },
      }),
    );
    await screen.findByRole("button", { name: "Изменить" });
    click("Изменить");
    await screen.findByRole("heading", { name: "Изменить публикацию" });
    fireEvent.change(within(openDialog()!).getByLabelText("Хэштеги"), {
      target: { value: "созвон запрещённый" },
    });
    click("Сохранить");
    await screen.findByText(
      "Один из хэштегов снят модератором, уберите добавленные теги.",
    );
    expect(
      within(openDialog()!)
        .getByLabelText("Хэштеги")
        .getAttribute("aria-invalid"),
    ).toBe("true");
    expect(
      (within(openDialog()!).getByLabelText("Хэштеги") as HTMLInputElement)
        .value,
    ).toBe("созвон запрещённый");
    expect(screen.queryByText(/Публикация изменилась/)).toBeNull();
    await act(settle);
    expect(puts(calls)).toHaveLength(1);
  });

  it("N1: модератор снял тег без смены revision — после 409 тега нет в форме, без автоповтора", async () => {
    const tagged = (tags: string[]) => ({
      ...OWN,
      tags,
      owner: { ...OWN.owner, metadata: { ...OWN.owner.metadata, tags } },
    });
    let conflicted = false;
    const { calls } = await openPost(
      OWN.id,
      server({
        routes: {
          [`GET ${OWN_URL}`]: () =>
            json(200, tagged(conflicted ? ["созвон"] : ["созвон", "кот"])),
          [`PUT ${OWN_URL}/metadata`]: () => {
            conflicted = true;
            return json(409, { code: "CONFLICT", message: "" });
          },
        },
      }),
    );
    await screen.findByRole("button", { name: "Изменить" });
    click("Изменить");
    await screen.findByRole("heading", { name: "Изменить публикацию" });
    const tags = () =>
      within(openDialog()!).getByLabelText("Хэштеги") as HTMLInputElement;
    expect(tags().value).toBe("созвон кот");
    click("Сохранить");
    await screen.findByText(
      "Один из хэштегов снят модератором, уберите добавленные теги.",
    );
    expect(tags().value).toBe("созвон");
    await act(settle);
    expect(puts(calls)).toHaveLength(1);
  });

  it("неизвестный исход: форма сохранена, без автоповтора", async () => {
    const { calls } = await openPost(
      OWN.id,
      server({
        routes: { [`PUT ${OWN_URL}/metadata`]: () => networkFailure() },
      }),
    );
    await screen.findByRole("button", { name: "Изменить" });
    click("Изменить");
    await screen.findByRole("heading", { name: "Изменить публикацию" });
    type("Подпись", "Черновик");
    click("Сохранить");
    await screen.findByText(/Ответ сервера не получен/);
    await act(settle);
    expect(puts(calls)).toHaveLength(1);
    expect((screen.getByLabelText("Подпись") as HTMLInputElement).value).toBe(
      "Черновик",
    );
  });
});

describe("удаление", () => {
  it.each([204, 404])(
    "подтверждение → DELETE → %i → /profile с заменой записи",
    async (status) => {
      const { calls, router } = await openPost(
        OWN.id,
        server({
          routes: {
            [`DELETE ${OWN_URL}`]: () =>
              status === 204
                ? empty(204)
                : json(404, { code: "NOT_FOUND", message: "" }),
          },
        }),
      );
      await screen.findByRole("button", { name: "Удалить" });
      click("Удалить");
      await screen.findByText("Удалить публикацию? Действие нельзя отменить.");
      expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
      fireEvent.click(
        screen.getAllByRole("button", { name: "Удалить" }).at(-1)!,
      );
      await screen.findByRole("heading", { name: "Мой профиль" });
      expect(router.state.historyAction).toBe("REPLACE");
      expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
    },
  );
});
