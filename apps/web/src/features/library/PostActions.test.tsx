// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { createLibraryFixtures } from "../../api/fixtures/library";
import {
  guestSession,
  json,
  memberSession,
  type TransportCall,
} from "../../test/mockTransport";
import { deferred, type } from "../accounts/renderAccounts";
import { click, openDialog, renderPosts, settle } from "../posts/renderPosts";
import { A, OWN, callsOf, libraryServer, meCalls } from "./renderLibrary";

afterEach(cleanup);

const LIKE = `/api/me/like/${A.id}`;
const SAVED = `/api/me/saved/${A.id}`;
const pressed = (name: string) =>
  screen.getByRole("button", { name }).getAttribute("aria-pressed");
const routesOf = (calls: TransportCall[]) =>
  meCalls(calls).map((c) => `${c.method} ${c.url.replace(/\?.*/, "")}`);

async function openPost(server = libraryServer(), id: string = A.id) {
  const view = renderPosts(`/posts/${id}`, server.respond);
  await screen.findByRole("button", { name: "Нравится" });
  await act(settle);
  return { ...view, fixtures: server.fixtures };
}

describe("лайк и сохранение на странице мема", () => {
  it("лайк независим от сохранения: снятие лайка не трогает сохранение и наоборот", async () => {
    const { calls } = await openPost(
      libraryServer({
        fixtures: createLibraryFixtures({ saved: [A.id], liked: [A.id] }),
      }),
    );
    expect(pressed("Нравится")).toBe("true");
    expect(pressed("Сохранить мем")).toBe("true");
    click("Нравится");
    await waitFor(() => expect(pressed("Нравится")).toBe("false"));
    await act(settle);
    expect(routesOf(calls)).toEqual([`DELETE ${LIKE}`]);
    expect(pressed("Сохранить мем")).toBe("true");

    click("Сохранить мем");
    within(openDialog()!).getByRole("heading", {
      name: "Убрать из сохранённого?",
    });
    fireEvent.click(
      within(openDialog()!).getByRole("button", { name: "Убрать" }),
    );
    await waitFor(() => expect(pressed("Сохранить мем")).toBe("false"));
    await act(settle);
    expect(routesOf(calls)).toEqual([`DELETE ${LIKE}`, `DELETE ${SAVED}`]);
    expect(pressed("Нравится")).toBe("false");
  });

  it("быстрые нажатия: один запрос в полёте, затем последнее желаемое состояние", async () => {
    const first = deferred<Response>();
    const server = libraryServer();
    let likes = 0;
    const { calls } = await openPost(
      libraryServer({
        fixtures: server.fixtures,
        routes: {
          [`PUT ${LIKE}`]: () =>
            likes++ === 0 ? first.promise : new Response(null, { status: 204 }),
        },
      }),
    );
    click("Нравится");
    click("Нравится");
    click("Нравится");
    click("Нравится");
    expect(pressed("Нравится")).toBe("false");
    await act(settle);
    expect(routesOf(calls)).toEqual([`PUT ${LIKE}`]);
    first.resolve(new Response(null, { status: 204 }));
    await waitFor(() => expect(routesOf(calls)).toHaveLength(2));
    await act(settle);
    // Желаемое — «не нравится»: после подтверждённого PUT ровно один DELETE.
    expect(routesOf(calls)).toEqual([`PUT ${LIKE}`, `DELETE ${LIKE}`]);
    expect(pressed("Нравится")).toBe("false");
  });

  it("нечётное число нажатий во время запроса — итог совпадает с отправленным, второго запроса нет", async () => {
    const first = deferred<Response>();
    const { calls } = await openPost(
      libraryServer({ routes: { [`PUT ${LIKE}`]: () => first.promise } }),
    );
    click("Нравится");
    click("Нравится");
    click("Нравится");
    first.resolve(new Response(null, { status: 204 }));
    await act(settle);
    expect(routesOf(calls)).toEqual([`PUT ${LIKE}`]);
    expect(pressed("Нравится")).toBe("true");
  });

  it("ошибка лайка: состояние с сервера и сообщение, без автоповтора", async () => {
    const { calls } = await openPost(
      libraryServer({
        routes: {
          [`PUT ${LIKE}`]: () =>
            json(500, { code: "INTERNAL_ERROR", message: "x" }),
        },
      }),
    );
    click("Нравится");
    expect(pressed("Нравится")).toBe("true");
    await screen.findByText("Не удалось поставить лайк. Повторите позже.");
    await act(settle);
    expect(pressed("Нравится")).toBe("false");
    expect(callsOf(calls, `PUT ${LIKE}`)).toHaveLength(1);
    expect(callsOf(calls, `GET /api/posts/${A.id}`).length).toBeGreaterThan(1);
  });

  it("автор видит число лайков, зритель — нет", async () => {
    await openPost(libraryServer(), OWN.id);
    screen.getByText("Лайков: 0");
    cleanup();
    await openPost();
    expect(screen.queryByText(/Лайков:/)).toBeNull();
  });

  it("после подтверждённого сохранения — «Мем сохранён» и «Выбрать коллекции»", async () => {
    const reply = deferred<Response>();
    await openPost(
      libraryServer({ routes: { [`PUT ${SAVED}`]: () => reply.promise } }),
    );
    click("Сохранить мем");
    expect(pressed("Сохранить мем")).toBe("true");
    expect(
      screen.queryByRole("button", { name: "Выбрать коллекции" }),
    ).toBeNull();
    reply.resolve(new Response(null, { status: 204 }));
    await screen.findByRole("button", { name: "Выбрать коллекции" });
    screen.getByText("Мем сохранён.");
  });
});

describe("ревью MB-208", () => {
  it("N3: на странице видимый текст «Сохранить мем» — он же доступное имя, состояние — aria-pressed", async () => {
    await openPost(
      libraryServer({ fixtures: createLibraryFixtures({ saved: [A.id] }) }),
    );
    const button = screen.getByRole("button", { name: "Сохранить мем" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.textContent).toBe("Сохранить мем");
    expect(button.hasAttribute("aria-label")).toBe(false);
  });

  it("N1: «Нравится», уход со страницы при PUT в полёте; страница снова загружена с liked: false; после 204 лайк стоит", async () => {
    const fixtures = createLibraryFixtures();
    const base = libraryServer({ fixtures });
    const later = deferred<void>();
    const view = await openPost(
      libraryServer({
        fixtures,
        routes: {
          [`PUT ${LIKE}`]: (call) =>
            later.promise.then(() => base.respond(call) as Response),
        },
      }),
    );
    click("Нравится");
    await act(settle);
    await act(() => view.router.navigate("/"));
    await screen.findByRole("heading", { name: "Лента" });
    await act(() => view.router.navigate(`/posts/${A.id}`));
    await screen.findByRole("button", { name: "Нравится" });
    await act(settle);
    expect(pressed("Нравится")).toBe("false");
    later.resolve();
    await act(settle);
    expect(pressed("Нравится")).toBe("true");
  });

  it("N1: быстро «лайк → снять» и уход со страницы — на сервер уходит последнее желаемое состояние", async () => {
    const fixtures = createLibraryFixtures();
    const base = libraryServer({ fixtures });
    const later = deferred<void>();
    const view = await openPost(
      libraryServer({
        fixtures,
        routes: {
          [`PUT ${LIKE}`]: (call) =>
            later.promise.then(() => base.respond(call) as Response),
        },
      }),
    );
    click("Нравится");
    click("Нравится");
    await act(settle);
    await act(() => view.router.navigate("/"));
    await screen.findByRole("heading", { name: "Лента" });
    later.resolve();
    await act(settle);
    expect(routesOf(view.calls)).toEqual([`PUT ${LIKE}`, `DELETE ${LIKE}`]);
    expect(fixtures.view(A).liked).toBe(false);
  });

  it("L6: смена сессии при запросе в полёте — отложенное состояние отброшено, запросов после смены нет", async () => {
    const first = deferred<Response>();
    const view = await openPost(
      libraryServer({ routes: { [`PUT ${LIKE}`]: () => first.promise } }),
    );
    click("Нравится");
    click("Нравится");
    await act(settle);
    expect(routesOf(view.calls)).toEqual([`PUT ${LIKE}`]);
    const before = view.calls.length;
    act(() => {
      view.api.applySession(
        memberSession("bob-token", "00000000-0000-4000-8000-0000000000b0"),
      );
    });
    first.resolve(new Response(null, { status: 204 }));
    await act(settle);
    await act(settle);
    // После смены — только чтение страницы мема в новой эпохе; цикл
    // отправки alice не делает ни одного запроса (ни DELETE, ни перечитывания).
    expect(view.calls.slice(before).map((c) => `${c.method} ${c.url}`)).toEqual(
      [`GET /api/posts/${A.id}`],
    );
  });
});

describe("диалог выбора коллекций", () => {
  const withCollections = () =>
    createLibraryFixtures({
      saved: [A.id],
      collections: [
        { name: "Первая", posts: [A.id] },
        { name: "Вторая", posts: [] },
        { name: "Третья", posts: [] },
      ],
    });
  const box = (name: string) =>
    within(openDialog()!).getByRole("checkbox", { name }) as HTMLInputElement;
  // Фикстуры отдают по 2 коллекции: «Третья» — на второй странице.
  const showThird = async () => {
    fireEvent.click(
      within(openDialog()!).getByRole("button", { name: "Показать ещё" }),
    );
    await within(openDialog()!).findByRole("checkbox", { name: "Третья" });
  };

  async function openOrganize(
    server = libraryServer({ fixtures: withCollections() }),
  ) {
    const view = await openPost(server);
    click("Выбрать коллекции");
    await within(openDialog()!).findByRole("checkbox", { name: "Первая" });
    return view;
  }

  it("containsPost отмечен; меняются только изменённые связи, без PUT сохранения", async () => {
    const { calls, fixtures } = await openOrganize();
    expect(
      meCalls(calls).find((c) => c.url.startsWith("/api/me/collections?"))?.url,
    ).toBe(`/api/me/collections?postId=${A.id}`);
    expect([box("Первая").checked, box("Вторая").checked]).toEqual([
      true,
      false,
    ]);
    fireEvent.click(box("Первая"));
    fireEvent.click(box("Вторая"));
    const before = meCalls(calls).length;
    click("Готово");
    await screen.findByText("Коллекции обновлены.");
    const [first, second] = fixtures.collections.map((c) => c.id);
    expect(
      routesOf(calls.slice(0))
        .slice(before)
        .filter((r) => !r.startsWith("GET")),
    ).toEqual([
      `DELETE /api/me/collections/${first}/posts/${A.id}`,
      `PUT /api/me/collections/${second}/posts/${A.id}`,
    ]);
    expect(callsOf(calls, `PUT ${SAVED}`)).toHaveLength(0);
    await waitFor(() => expect(openDialog()).toBeNull());
  });

  it("мем в двух коллекциях", async () => {
    const { fixtures } = await openOrganize();
    await showThird();
    fireEvent.click(box("Вторая"));
    fireEvent.click(box("Третья"));
    click("Готово");
    await screen.findByText("Коллекции обновлены.");
    expect(fixtures.collections.map((c) => c.posts.includes(A.id))).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("409: «Мем больше не сохранён», перечитаны пост и коллекции, PUT сохранения не отправлен", async () => {
    const server = libraryServer({ fixtures: withCollections() });
    const { calls } = await openOrganize(server);
    // Сохранение снято на другом устройстве.
    await server.respond({
      url: SAVED,
      method: "DELETE",
      headers: new Headers(),
      body: undefined,
      signal: undefined,
      credentials: undefined,
    });
    const posts = callsOf(calls, `GET /api/posts/${A.id}`).length;
    const lists = calls.filter((c) =>
      c.url.startsWith("/api/me/collections?"),
    ).length;
    fireEvent.click(box("Вторая"));
    click("Готово");
    await screen.findByText("Мем больше не сохранён.");
    await act(settle);
    expect(callsOf(calls, `GET /api/posts/${A.id}`).length).toBeGreaterThan(
      posts,
    );
    expect(
      calls.filter((c) => c.url.startsWith("/api/me/collections?")).length,
    ).toBeGreaterThan(lists);
    expect(callsOf(calls, `PUT ${SAVED}`)).toHaveLength(0);
    await waitFor(() => expect(pressed("Сохранить мем")).toBe("false"));
  });

  it("L2: созданная в диалоге коллекция вне загруженной страницы получает PUT членства", async () => {
    const fixtures = createLibraryFixtures({
      saved: [A.id],
      collections: [
        { name: "Первая", posts: [] },
        { name: "Вторая", posts: [] },
      ],
    });
    const { calls } = await openOrganize(libraryServer({ fixtures }));
    type("Название коллекции", "Новая");
    fireEvent.click(
      within(openDialog()!).getByRole("button", { name: "Создать коллекцию" }),
    );
    const created = (await within(openDialog()!).findByRole("checkbox", {
      name: "Новая",
    })) as HTMLInputElement;
    // Созданная коллекция отмечена автоматически — без клика по флажку.
    expect(created.checked).toBe(true);
    click("Готово");
    await screen.findByText("Коллекции обновлены.");
    const id = fixtures.collections.find((c) => c.name === "Новая")!.id;
    expect(
      callsOf(calls, `PUT /api/me/collections/${id}/posts/${A.id}`),
    ).toHaveLength(1);
  });

  it("L10: «Готово» без изменений закрывает диалог без сообщения и запросов", async () => {
    const { calls } = await openOrganize();
    const before = meCalls(calls).length;
    click("Готово");
    await waitFor(() => expect(openDialog()).toBeNull());
    await act(settle);
    expect(screen.queryByText("Коллекции обновлены.")).toBeNull();
    expect(
      meCalls(calls)
        .slice(before)
        .filter((c) => c.method !== "GET"),
    ).toEqual([]);
  });

  it("L10, L3: после 409 флажки и «Готово» заблокированы; после «Закрыть» фокус на «Сохранить мем»", async () => {
    const server = libraryServer({ fixtures: withCollections() });
    await openOrganize(server);
    await server.respond({
      url: SAVED,
      method: "DELETE",
      headers: new Headers(),
      body: undefined,
      signal: undefined,
      credentials: undefined,
    });
    fireEvent.click(box("Вторая"));
    click("Готово");
    await screen.findByText("Мем больше не сохранён.");
    await act(settle);
    const dialog = within(openDialog()!);
    for (const c of dialog.getAllByRole("checkbox"))
      expect((c as HTMLInputElement).disabled).toBe(true);
    expect(
      (dialog.getByRole("button", { name: "Готово" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(dialog.getByRole("button", { name: "Закрыть" }));
    await act(settle);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Сохранить мем" }),
    );
  });

  it("L5: после снятия и повторного сохранения список перечитывается, «Готово» недоступна до ответа", async () => {
    const fixtures = withCollections();
    const base = libraryServer({ fixtures });
    const later = deferred<void>();
    let lists = 0;
    await openOrganize(
      libraryServer({
        fixtures,
        routes: {
          [`GET /api/me/collections?postId=${A.id}`]: (call) =>
            lists++ === 0
              ? base.respond(call)
              : later.promise.then(() => base.respond(call) as Response),
        },
      }),
    );
    fireEvent.click(
      within(openDialog()!).getByRole("button", { name: "Закрыть" }),
    );
    await act(settle);
    click("Сохранить мем");
    fireEvent.click(
      within(openDialog()!).getByRole("button", { name: "Убрать" }),
    );
    await waitFor(() => expect(pressed("Сохранить мем")).toBe("false"));
    await act(settle);
    click("Сохранить мем");
    await screen.findByRole("button", { name: "Выбрать коллекции" });
    click("Выбрать коллекции");
    await act(settle);
    const done = () =>
      within(openDialog()!).getByRole("button", {
        name: /Готово|Сохраняем/,
      }) as HTMLButtonElement;
    expect(done().disabled).toBe(true);
    later.resolve();
    await act(settle);
    expect(done().disabled).toBe(false);
    expect(box("Первая").checked).toBe(false);
  });

  it("частичный успех: сбой одной связи не отменяет сохранение и остальные изменения", async () => {
    const fixtures = withCollections();
    const [, second, third] = fixtures.collections.map((c) => c.id);
    const { calls } = await openOrganize(
      libraryServer({
        fixtures,
        routes: {
          [`PUT /api/me/collections/${third}/posts/${A.id}`]: () =>
            json(500, { code: "INTERNAL_ERROR", message: "x" }),
        },
      }),
    );
    await showThird();
    fireEvent.click(box("Вторая"));
    fireEvent.click(box("Третья"));
    click("Готово");
    await screen.findByText(
      "Не удалось изменить: «Третья». Остальные изменения сохранены.",
    );
    expect(openDialog()).not.toBeNull();
    expect(fixtures.collections.find((c) => c.id === second)!.posts).toEqual([
      A.id,
    ]);
    expect(callsOf(calls, `DELETE ${SAVED}`)).toHaveLength(0);
    expect(pressed("Сохранить мем")).toBe("true");
  });
});

describe("гость: сохранение после входа", () => {
  it("«Сохранить» → вход → ровно один PUT сохранения (ResumeIntent MB-203)", async () => {
    let member = false;
    const server = libraryServer({
      session: () => (member ? memberSession() : guestSession()),
      routes: {
        "POST /api/session": () => {
          member = true;
          return json(200, memberSession());
        },
      },
    });
    const { calls } = renderPosts(`/posts/${A.id}`, server.respond);
    await screen.findByRole("button", { name: "Сохранить мем" });
    await act(settle);
    click("Сохранить мем");
    await screen.findByRole("heading", { name: "Вход" });
    expect(meCalls(calls)).toHaveLength(0);
    type("Почта", "member@example.com");
    type("Пароль", "пароль");
    click("Войти");
    await screen.findByText("Мем сохранён.");
    await act(settle);
    expect(callsOf(calls, `PUT ${SAVED}`)).toHaveLength(1);
    await waitFor(() => expect(pressed("Сохранить мем")).toBe("true"));
  });
});
