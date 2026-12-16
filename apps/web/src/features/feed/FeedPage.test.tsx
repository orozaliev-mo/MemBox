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
import { fixtureFeedPage } from "../../api/fixtures/catalog";
import {
  empty,
  json,
  memberSession,
  networkFailure,
  type TransportCall,
} from "../../test/mockTransport";
import {
  POSTS,
  RUN_PATH,
  cards,
  feedServer,
  intersect,
  loadImage,
  pageCalls,
  renderFeed,
  runIds,
  seeMiddle,
  viewBodies,
} from "./renderFeed";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((r) => (resolve = r));
  return { promise, resolve };
}

const page = (
  pageNo: number,
  items: typeof POSTS,
  tail: "more" | "catalog_empty" | "all_viewed" | "check_new",
) => json(200, { pageNo, nextPage: pageNo + 1, items, tail });

/** «Повторить» ленты (у ServerStatus своя кнопка). */
const retry = () =>
  fireEvent.click(
    within(
      screen.getByText("Не удалось загрузить мемы").parentElement!,
    ).getByRole("button", { name: "Повторить" }),
  );

async function opened(count: number) {
  await waitFor(() => expect(cards()).toHaveLength(count));
}

describe("порции ленты", () => {
  it("открывает контекст, затем порцию 0 того же runId; карточки по выдаче со ссылками", async () => {
    const { calls } = renderFeed(feedServer());
    await opened(10);
    const order = calls
      .filter((c) => c.method === "PUT")
      .map((c) => c.url.replace(/[0-9a-f-]{36}/, "RUN"));
    expect(order).toEqual(["/api/feeds/RUN", "/api/feeds/RUN/pages/0"]);
    expect(runIds(calls)).toHaveLength(1);
    const first = cards()[0]!;
    expect(
      within(first).getByRole("link", { name: POSTS[0]!.caption! }),
    ).toHaveProperty("pathname", `/posts/${POSTS[0]!.id}`);
    expect(
      within(first).getByRole("link", { name: "@kotofey" }),
    ).toHaveProperty("pathname", `/profiles/${POSTS[0]!.author.id}`);
    expect(cards().map((c) => c.querySelector("img")!.alt)).toEqual(
      POSTS.slice(0, 10).map((p) => p.caption),
    );
    // MB-208: общая карточка ui/PostCard с кнопками лайка, сохранения и жалобы.
    for (const name of ["Нравится", "Сохранить мем", "Пожаловаться"])
      within(first).getByRole("button", { name });
  });

  it("одно пересечение ориентира — один запрос, повторное во время загрузки не создаёт второй", async () => {
    const next = deferred();
    const { calls } = renderFeed(
      feedServer({
        page: (n) => (n === 0 ? json(200, fixtureFeedPage(0)) : next.promise),
      }),
    );
    await opened(10);
    const landmark = cards()[8]!;
    intersect(landmark);
    intersect(landmark, false);
    intersect(landmark);
    await settle();
    expect(pageCalls(calls)).toEqual([0, 1]);
    next.resolve(json(200, fixtureFeedPage(1)));
    await opened(12);
    await settle();
    expect(pageCalls(calls)).toEqual([0, 1]);
  });

  it("ориентир — предпоследняя карточка в порядке выдачи, последняя запроса не создаёт", async () => {
    const { calls } = renderFeed(feedServer());
    await opened(10);
    intersect(cards()[9]!);
    intersect(cards()[7]!);
    await settle();
    expect(pageCalls(calls)).toEqual([0]);
    intersect(cards()[8]!);
    await opened(12);
    expect(pageCalls(calls)).toEqual([0, 1]);
  });

  it("единственная карточка с tail=more — сама ориентир", async () => {
    const { calls } = renderFeed(
      feedServer({
        page: (n) =>
          n === 0
            ? page(0, POSTS.slice(0, 1), "more")
            : page(n, [], "check_new"),
      }),
    );
    await opened(1);
    intersect(cards()[0]!);
    await screen.findByRole("button", { name: "Проверить новые" });
    expect(pageCalls(calls)).toEqual([0, 1]);
  });

  it("ошибка подгрузки оставляет карточки, «Повторить» запрашивает тот же номер", async () => {
    const { calls } = renderFeed(
      feedServer({
        page: (n, attempt) =>
          n === 1 && attempt === 0
            ? networkFailure()
            : json(200, fixtureFeedPage(n)),
      }),
    );
    await opened(10);
    intersect(cards()[8]!);
    await screen.findByText("Не удалось загрузить мемы");
    expect(cards()).toHaveLength(10);
    // Ориентир снова виден — автоматического повтора нет.
    intersect(cards()[8]!, false);
    intersect(cards()[8]!);
    await settle();
    expect(pageCalls(calls)).toEqual([0, 1]);
    retry();
    await opened(12);
    expect(pageCalls(calls)).toEqual([0, 1, 1]);
    expect(runIds(calls)).toHaveLength(1);
    expect(screen.queryByText("Не удалось загрузить мемы")).toBeNull();
  });

  it("ошибка порции 0 — «Повторить» запрашивает порцию 0 того же контекста", async () => {
    const { calls } = renderFeed(
      feedServer({
        page: (n, attempt) =>
          attempt === 0 ? networkFailure() : json(200, fixtureFeedPage(n)),
      }),
    );
    await screen.findByText("Не удалось загрузить мемы");
    retry();
    await opened(10);
    expect(pageCalls(calls)).toEqual([0, 0]);
    expect(runIds(calls)).toHaveLength(1);
  });

  it("12 мемов — порции 10 и 2, в конце «Проверить новые» берёт следующий номер, пустой ответ не зацикливается", async () => {
    const { calls } = renderFeed(feedServer());
    await opened(10);
    intersect(cards()[8]!);
    await opened(12);
    const check = await screen.findByRole("button", {
      name: "Проверить новые",
    });
    expect(screen.queryByText("Вы посмотрели все мемы")).toBeNull();
    intersect(cards()[10]!);
    await settle();
    expect(pageCalls(calls)).toEqual([0, 1]);
    fireEvent.click(check);
    await screen.findByText("Вы посмотрели все мемы");
    expect(pageCalls(calls)).toEqual([0, 1, 2]);
    intersect(check.closest("[data-end]")!);
    await settle();
    expect(pageCalls(calls)).toEqual([0, 1, 2]);
    expect(cards()).toHaveLength(12);
  });

  it("пустой каталог — «Мемов пока нет» и «Проверить новые»", async () => {
    const { calls } = renderFeed(feedServer({ total: 0 }));
    await screen.findByText("Мемов пока нет");
    click("Проверить новые");
    await settle();
    expect(pageCalls(calls)).toEqual([0, 1]);
    expect(screen.getByText("Мемов пока нет")).toBeTruthy();
  });

  it("у конца после новых просмотров — один запрос следующей порции для актуализации", async () => {
    const { calls } = renderFeed(
      feedServer({
        page: (n) =>
          n === 0
            ? page(0, POSTS.slice(0, 2), "check_new")
            : page(n, [], "all_viewed"),
      }),
    );
    await opened(2);
    const end = screen
      .getByRole("button", { name: "Проверить новые" })
      .closest("[data-end]")!;
    intersect(end);
    await settle();
    expect(pageCalls(calls)).toEqual([0]);
    loadImage(cards()[0]!);
    seeMiddle(cards()[0]!);
    await screen.findByText("Вы посмотрели все мемы");
    expect(pageCalls(calls)).toEqual([0, 1]);
    intersect(
      screen.getByText("Вы посмотрели все мемы").closest("[data-end]")!,
    );
    await settle();
    expect(pageCalls(calls)).toEqual([0, 1]);
    // После all_viewed новый подтверждённый просмотр запросов не создаёт.
    loadImage(cards()[1]!);
    seeMiddle(cards()[1]!);
    await waitFor(() => expect(viewBodies(calls)).toHaveLength(2));
    await settle();
    expect(pageCalls(calls)).toEqual([0, 1]);
  });

  it.each([404, 409, 410])(
    "%i на подгрузке — новый контекст с порции 0",
    async (status) => {
      let expiring: string | undefined;
      const { calls } = renderFeed(
        feedServer({
          page: (n, _attempt, runId) => {
            expiring ??= runId;
            return n === 1 && runId === expiring
              ? json(status, {
                  code: "RUN_EXPIRED",
                  message: "Лента устарела.",
                })
              : json(200, fixtureFeedPage(n));
          },
        }),
      );
      await opened(10);
      const first = runIds(calls)[0];
      intersect(cards()[8]!);
      await waitFor(() => expect(runIds(calls)).toHaveLength(2));
      await opened(10);
      expect(runIds(calls)[1]).not.toBe(first);
      expect(pageCalls(calls)).toEqual([0, 1, 0]);
    },
  );

  const gone = (status: number) =>
    json(status, { code: "RUN_EXPIRED", message: "Лента устарела." });
  const opens = (calls: TransportCall[]) =>
    calls.filter((c) => c.method === "PUT" && RUN_PATH.test(c.url)).length;

  it("(а) порция 0 потеряна, при повторе 410 — новый контекст и порция 0", async () => {
    let expiring: string | undefined;
    const { calls } = renderFeed(
      feedServer({
        page: (n, attempt, runId) => {
          expiring ??= runId;
          if (runId !== expiring) return json(200, fixtureFeedPage(n));
          return attempt === 0 ? networkFailure() : gone(410);
        },
      }),
    );
    await screen.findByText("Не удалось загрузить мемы");
    expect(runIds(calls)).toHaveLength(1);
    retry();
    await opened(10);
    expect(runIds(calls)).toHaveLength(2);
    expect(pageCalls(calls)).toEqual([0, 0, 0]);
  });

  it("(б) открытие подтверждено, порция 0 — 404: новый контекст", async () => {
    let expiring: string | undefined;
    const { calls } = renderFeed(
      feedServer({
        page: (n, _attempt, runId) => {
          expiring ??= runId;
          return runId === expiring ? gone(404) : json(200, fixtureFeedPage(n));
        },
      }),
    );
    await opened(10);
    expect(runIds(calls)).toHaveLength(2);
    expect(pageCalls(calls)).toEqual([0, 0]);
  });

  it("(в) постоянный 404 на открытии — обычная ошибка, «Повторить» снова открывает тот же контекст", async () => {
    const { calls } = renderFeed(feedServer({ open: () => gone(404) }));
    await screen.findByText("Не удалось загрузить мемы");
    await settle();
    expect(opens(calls)).toBe(1);
    expect(pageCalls(calls)).toEqual([]);
    retry();
    await waitFor(() => expect(opens(calls)).toBe(2));
    await screen.findByText("Не удалось загрузить мемы");
    await settle();
    expect(opens(calls)).toBe(2);
    expect(runIds(calls)).toHaveLength(1);
  });

  it("(г) 410 на гостевой истории перед порцией 0 — новый контекст", async () => {
    localStorage.setItem(
      "membox.views",
      JSON.stringify({ guest: [POSTS[0]!.id], members: {} }),
    );
    let expiring: string | undefined;
    const { calls } = renderFeed(
      feedServer({
        views: (call) => {
          const { runId } = JSON.parse(call.body as string) as {
            runId: string;
          };
          expiring ??= runId;
          return runId === expiring ? gone(410) : empty(204);
        },
      }),
    );
    await opened(10);
    expect(runIds(calls)).toHaveLength(2);
    expect(pageCalls(calls)).toEqual([0]);
  });

  it("(д) новый контекст тоже 410 — обычная ошибка без цепочки перезапусков", async () => {
    const { calls } = renderFeed(feedServer({ open: () => gone(410) }));
    await screen.findByText("Не удалось загрузить мемы");
    await settle();
    expect(opens(calls)).toBe(2);
    expect(runIds(calls)).toHaveLength(2);
    retry();
    await waitFor(() => expect(opens(calls)).toBe(4));
    await screen.findByText("Не удалось загрузить мемы");
    await settle();
    expect(opens(calls)).toBe(4);
  });

  it("после догрузки прежний ориентир, оставшийся на экране, следующую порцию не запрашивает", async () => {
    const { calls } = renderFeed(
      feedServer({
        page: (n) =>
          page(n, POSTS.slice(n * 4, n * 4 + 4), n < 2 ? "more" : "check_new"),
      }),
    );
    await opened(4);
    intersect(cards()[2]!);
    await opened(8);
    await settle();
    expect(pageCalls(calls)).toEqual([0, 1]);
    intersect(cards()[6]!);
    await opened(12);
    expect(pageCalls(calls)).toEqual([0, 1, 2]);
  });
});

describe("просмотры", () => {
  it("засчитывается середина загруженного изображения, один раз, с runId", async () => {
    const { calls } = renderFeed(feedServer());
    await opened(10);
    const card = cards()[2]!;
    expect(card.querySelector("[data-view]")).toBeNull();
    loadImage(card);
    await settle();
    expect(viewBodies(calls)).toEqual([]);
    seeMiddle(card);
    seeMiddle(card);
    await settle();
    expect(viewBodies(calls)).toEqual([
      { postIds: [POSTS[2]!.id], runId: runIds(calls)[0] },
    ]);
  });

  it("пакет в полёте: новые ID уходят следующим пакетом; сбой не теряет ID", async () => {
    const first = deferred();
    let n = 0;
    const { calls } = renderFeed(
      feedServer({
        views: () =>
          n++ === 0 ? first.promise : n === 2 ? networkFailure() : empty(204),
      }),
    );
    await opened(10);
    const see = (i: number) => {
      loadImage(cards()[i]!);
      seeMiddle(cards()[i]!);
    };
    see(0);
    see(1);
    see(2);
    await settle();
    expect(viewBodies(calls).map((b) => b.postIds)).toEqual([[POSTS[0]!.id]]);
    first.resolve(empty(204));
    await waitFor(() => expect(viewBodies(calls)).toHaveLength(2));
    expect(viewBodies(calls)[1]!.postIds).toEqual([POSTS[1]!.id, POSTS[2]!.id]);
    // Второй пакет потерян — ID остаются и уходят со следующим просмотром.
    see(3);
    await waitFor(() => expect(viewBodies(calls)).toHaveLength(3));
    expect(viewBodies(calls)[2]!.postIds).toEqual([
      POSTS[1]!.id,
      POSTS[2]!.id,
      POSTS[3]!.id,
    ]);
  });

  it("гость: просмотр сохраняется в браузере; перед порцией 0 история уходит пакетами по 100 с runId", async () => {
    const stored = Array.from(
      { length: 150 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    localStorage.setItem(
      "membox.views",
      JSON.stringify({ guest: stored, members: {} }),
    );
    const { calls } = renderFeed(feedServer());
    await opened(10);
    const run = runIds(calls)[0];
    const bodies = viewBodies(calls);
    expect(bodies.map((b) => (b.postIds as string[]).length)).toEqual([
      100, 50,
    ]);
    expect(bodies.every((b) => b.runId === run)).toBe(true);
    const order = calls.map((c) => `${c.method} ${c.url}`);
    expect(order.lastIndexOf("POST /api/views")).toBeLessThan(
      order.findIndex((r) => r.endsWith("/pages/0")),
    );
    loadImage(cards()[0]!);
    seeMiddle(cards()[0]!);
    const saved = JSON.parse(localStorage.getItem("membox.views")!) as {
      guest: string[];
    };
    expect(saved.guest).toEqual([...stored, POSTS[0]!.id]);
  });

  it("404 или 410 на POST /views — новый контекст, неподтверждённые ID уходят с новым runId", async () => {
    let expiring: string | undefined;
    // Участник: у гостя история браузера ушла бы ещё и перед порцией 0.
    const { calls } = renderFeed(
      feedServer({
        member: true,
        views: (call) => {
          const { runId } = JSON.parse(call.body as string) as {
            runId: string;
          };
          expiring ??= runId;
          return runId === expiring
            ? json(410, { code: "RUN_EXPIRED", message: "Лента устарела." })
            : empty(204);
        },
      }),
    );
    await opened(10);
    const first = runIds(calls)[0];
    loadImage(cards()[2]!);
    seeMiddle(cards()[2]!);
    await waitFor(() => expect(runIds(calls)).toHaveLength(2));
    await opened(10);
    const fresh = runIds(calls)[1];
    expect(fresh).not.toBe(first);
    expect(pageCalls(calls)).toEqual([0, 0]);
    await waitFor(() => expect(viewBodies(calls)).toHaveLength(2));
    expect(viewBodies(calls)).toEqual([
      { postIds: [POSTS[2]!.id], runId: first },
      { postIds: [POSTS[2]!.id], runId: fresh },
    ]);
  });
});

describe("«Проверить новые» и неподтверждённые просмотры", () => {
  const endOfFeed = (
    views: (attempt: number) => Response | Error | Promise<Response>,
  ) => {
    let n = 0;
    return renderFeed(
      feedServer({
        member: true,
        page: (p) =>
          p === 0
            ? page(0, POSTS.slice(0, 1), "check_new")
            : page(p, [], "check_new"),
        views: () => views(n++),
      }),
    );
  };
  const order = (calls: TransportCall[]) =>
    calls
      .map((c) => `${c.method} ${c.url.replace(/[0-9a-f-]{36}/, "RUN")}`)
      .filter((r) => r === "POST /api/views" || r.includes("/pages/"));

  it("сначала отправляет неподтверждённый просмотр, затем запрашивает порцию; подтверждённый не повторяется", async () => {
    const { calls } = endOfFeed((n) =>
      n === 0 ? networkFailure() : empty(204),
    );
    await opened(1);
    loadImage(cards()[0]!);
    seeMiddle(cards()[0]!);
    await waitFor(() => expect(viewBodies(calls)).toHaveLength(1));
    await settle();
    click("Проверить новые");
    await waitFor(() => expect(pageCalls(calls)).toEqual([0, 1]));
    await settle();
    expect(viewBodies(calls).map((b) => b.postIds)).toEqual([
      [POSTS[0]!.id],
      [POSTS[0]!.id],
    ]);
    expect(order(calls)).toEqual([
      "PUT /api/feeds/RUN/pages/0",
      "POST /api/views",
      "POST /api/views",
      "PUT /api/feeds/RUN/pages/1",
    ]);
    click("Проверить новые");
    await waitFor(() => expect(pageCalls(calls)).toEqual([0, 1, 2]));
    await settle();
    expect(viewBodies(calls)).toHaveLength(2);
  });

  it("порция запрашивается только после ответа на повторную отправку", async () => {
    const retried = deferred();
    const { calls } = endOfFeed((n) =>
      n === 0 ? networkFailure() : retried.promise,
    );
    await opened(1);
    loadImage(cards()[0]!);
    seeMiddle(cards()[0]!);
    await waitFor(() => expect(viewBodies(calls)).toHaveLength(1));
    await settle();
    click("Проверить новые");
    await waitFor(() => expect(viewBodies(calls)).toHaveLength(2));
    await settle();
    expect(pageCalls(calls)).toEqual([0]);
    retried.resolve(empty(204));
    await waitFor(() => expect(pageCalls(calls)).toEqual([0, 1]));
  });

  it("пакет в полёте: порция ждёт его ответа; двойное нажатие — один запрос порции", async () => {
    const inFlight = deferred();
    const { calls } = endOfFeed(() => inFlight.promise);
    await opened(1);
    loadImage(cards()[0]!);
    seeMiddle(cards()[0]!);
    await waitFor(() => expect(viewBodies(calls)).toHaveLength(1));
    click("Проверить новые");
    click("Проверить новые");
    await settle();
    expect(pageCalls(calls)).toEqual([0]);
    expect(viewBodies(calls)).toHaveLength(1);
    inFlight.resolve(empty(204));
    await waitFor(() => expect(pageCalls(calls)).toEqual([0, 1]));
    await settle();
    expect(pageCalls(calls)).toEqual([0, 1]);
    expect(viewBodies(calls)).toHaveLength(1);
  });

  it("повторный сбой отправки не мешает запросу порции, ID остаётся в очереди", async () => {
    const { calls } = endOfFeed(() => networkFailure());
    await opened(1);
    loadImage(cards()[0]!);
    seeMiddle(cards()[0]!);
    await waitFor(() => expect(viewBodies(calls)).toHaveLength(1));
    await settle();
    click("Проверить новые");
    await waitFor(() => expect(pageCalls(calls)).toEqual([0, 1]));
    await settle();
    expect(viewBodies(calls)).toHaveLength(2);
    click("Проверить новые");
    await waitFor(() => expect(pageCalls(calls)).toEqual([0, 1, 2]));
    expect(viewBodies(calls).map((b) => b.postIds)).toEqual([
      [POSTS[0]!.id],
      [POSTS[0]!.id],
      [POSTS[0]!.id],
    ]);
  });
});

describe("импорт гостевых просмотров перед порцией 0 участника", () => {
  const guestList = (n = 3) => {
    const stored = Array.from(
      { length: n },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    localStorage.setItem(
      "membox.views",
      JSON.stringify({ guest: stored, members: {} }),
    );
    return stored;
  };
  const order = (calls: TransportCall[]) =>
    calls
      .map((c) => `${c.method} ${c.url.replace(/[0-9a-f-]{36}/, "RUN")}`)
      .filter((r) => r === "POST /api/views" || r.endsWith("/pages/0"));

  it("ответ /views задержан — порция 0 ждёт завершения импорта", async () => {
    const stored = guestList();
    const views = deferred();
    const { calls } = renderFeed(
      feedServer({ member: true, views: () => views.promise }),
    );
    await waitFor(() => expect(viewBodies(calls)).toHaveLength(1));
    await settle();
    expect(viewBodies(calls)).toEqual([{ postIds: stored }]);
    expect(pageCalls(calls)).toEqual([]);
    views.resolve(empty(204));
    await opened(10);
    expect(order(calls)).toEqual([
      "POST /api/views",
      "PUT /api/feeds/RUN/pages/0",
    ]);
  });

  it("сбой /views — порция 0 всё равно загружается", async () => {
    guestList();
    const { calls } = renderFeed(
      feedServer({ member: true, views: () => networkFailure() }),
    );
    await opened(10);
    expect(order(calls)).toEqual([
      "POST /api/views",
      "PUT /api/feeds/RUN/pages/0",
    ]);
  });

  it("импорт прошлой эпохи не задерживает ленту новой", async () => {
    guestList();
    const views = deferred();
    const { calls, api } = renderFeed(
      feedServer({ member: true, views: () => views.promise }),
    );
    await waitFor(() => expect(viewBodies(calls)).toHaveLength(1));
    expect(pageCalls(calls)).toEqual([]);
    act(() => {
      api.applySession(
        memberSession("other", "00000000-0000-4000-8000-0000000000bb"),
      );
    });
    await opened(10);
    expect(pageCalls(calls)).toEqual([0]);
    expect(viewBodies(calls)).toHaveLength(1);
  });
});

describe("раскладка", () => {
  it("две колонки: каждая карточка в более короткую, порядок DOM — по выдаче", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(306);
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(390);
    renderFeed(feedServer());
    await opened(10);
    const lefts = cards().map((c) => (c as HTMLElement).style.left);
    // 306 px, промежуток 6 px → колонки по 150 px.
    expect(new Set(lefts)).toEqual(new Set(["0px", "156px"]));
    expect(lefts.slice(0, 2)).toEqual(["0px", "156px"]);
    expect(cards().map((c) => c.getAttribute("aria-posinset"))).toEqual(
      POSTS.slice(0, 10).map((_, i) => String(i + 1)),
    );
  });
});

describe("интересы при открытии ленты (ADR MB-205)", () => {
  const interestsServer = (options: { sessionAfterPut?: "fail" } = {}) => {
    let done = false;
    let put = false;
    return feedServer({
      member: true,
      interestsDone: () => done,
      routes: {
        "PUT /api/me/interests": () => {
          done = true;
          put = true;
          return empty(204);
        },
        "GET /api/session": () => {
          if (put && options.sessionAfterPut === "fail")
            return networkFailure();
          return json(200, {
            authenticated: true,
            csrfToken: "member-token",
            expiresAt: "2026-12-18T12:00:00Z",
            user: {
              id: "00000000-0000-4000-8000-000000000011",
              nickname: "tester",
            },
            role: "member",
            interestsDone: done,
          });
        },
      },
    });
  };

  it("(а) interestsDone=false → /interests; «Пропустить» → лента без повторного перехода", async () => {
    const { router, visits, calls } = renderFeed(interestsServer());
    await screen.findByRole("heading", { name: "Интересы" });
    expect(pageCalls(calls)).toEqual([]);
    await screen.findByRole("button", { name: "Работа" });
    click("Пропустить");
    await opened(10);
    await settle();
    expect(router.state.location.pathname).toBe("/");
    expect(visits.filter((p) => p === "/interests")).toHaveLength(1);
  });

  it("(б) PUT 204, перечитать сессию не удалось — лента без перехода на /interests и без петли", async () => {
    const { router, visits } = renderFeed(
      interestsServer({ sessionAfterPut: "fail" }),
    );
    await screen.findByRole("button", { name: "Работа" });
    click("Пропустить");
    await opened(10);
    await settle();
    expect(router.state.location.pathname).toBe("/");
    expect(visits.filter((p) => p === "/interests")).toHaveLength(1);
    expect(visits.length).toBeLessThanOrEqual(3);
  });

  it("(в) гость: «Создать» → вход → лента с открытым диалогом, без перехода на /interests", async () => {
    let member = false;
    const { router, visits } = renderFeed(
      feedServer({
        member: () => member,
        interestsDone: () => false,
        routes: {
          "POST /api/session": () => {
            member = true;
            return json(200, {
              authenticated: true,
              csrfToken: "member-token",
              expiresAt: "2026-12-18T12:00:00Z",
              user: {
                id: "00000000-0000-4000-8000-000000000011",
                nickname: "tester",
              },
              role: "member",
              interestsDone: false,
            });
          },
        },
      }),
    );
    await opened(10);
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Создать" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    click("Создать");
    await screen.findByRole("heading", { name: "Вход" });
    fireEvent.change(screen.getByLabelText("Почта"), {
      target: { value: "member@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Пароль"), {
      target: { value: "пароль" },
    });
    click("Войти");
    await waitFor(() =>
      expect(document.querySelector("dialog[open]")).not.toBeNull(),
    );
    await opened(10);
    await settle();
    expect(router.state.location.pathname).toBe("/");
    expect(visits).not.toContain("/interests");
    expect(router.state.location.state).toEqual({ resumed: true });
  });

  it("(г) гость сохранил мем, вошёл, затем перешёл в ленту по меню — интересы предлагаются", async () => {
    let member = false;
    const { router } = renderFeed(
      feedServer({
        member: () => member,
        interestsDone: () => false,
        routes: {
          "POST /api/session": () => {
            member = true;
            return json(200, {
              authenticated: true,
              csrfToken: "member-token",
              expiresAt: "2026-12-18T12:00:00Z",
              user: {
                id: "00000000-0000-4000-8000-000000000011",
                nickname: "tester",
              },
              role: "member",
              interestsDone: false,
            });
          },
          [`GET /api/posts/${POSTS[0]!.id}`]: () => json(200, POSTS[0]),
          [`PUT /api/me/saved/${POSTS[0]!.id}`]: () => empty(204),
        },
      }),
      `/posts/${POSTS[0]!.id}`,
    );
    await screen.findByRole("heading", { name: `Мем ${POSTS[0]!.id}` });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/posts/${POSTS[0]!.id}`),
    );
    await settle();
    click("Сохранить");
    await screen.findByRole("heading", { name: "Вход" });
    fireEvent.change(screen.getByLabelText("Почта"), {
      target: { value: "member@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Пароль"), {
      target: { value: "пароль" },
    });
    click("Войти");
    await screen.findByText("Мем сохранён.");
    await act(() => router.navigate("/"));
    await screen.findByRole("heading", { name: "Интересы" });
  });
});

describe("позиция при «Назад» и «Вперёд»", () => {
  it("возврат к ленте восстанавливает прокрутку после отрисовки порций", async () => {
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(
      5000,
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(306);
    const scrollTo = vi.fn();
    vi.spyOn(window, "scrollTo").mockImplementation(scrollTo);
    const { router } = renderFeed(feedServer());
    await opened(10);
    Object.defineProperty(window, "scrollY", {
      value: 1234,
      configurable: true,
    });
    fireEvent.scroll(window);
    await act(() => router.navigate(`/posts/${POSTS[0]!.id}`));
    Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
    scrollTo.mockClear();
    await act(() => router.navigate(-1));
    await opened(10);
    expect(scrollTo).toHaveBeenCalledWith(0, 1234);
  });
});
