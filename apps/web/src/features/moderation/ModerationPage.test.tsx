// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { ApiProvider } from "../../api/ApiProvider";
import { fixtureReports } from "../../api/fixtures/moderation";
import {
  empty,
  guestSession,
  json,
  memberSession,
  networkFailure,
  type TransportCall,
} from "../../test/mockTransport";
import { createTestApi } from "../../test/testApi";
import { AccountPanel } from "../accounts/AccountPanel";
import { deferred } from "../accounts/renderAccounts";
import { LoginPage } from "../accounts/LoginPage";
import { SessionLayout } from "../accounts/SessionLayout";
import { click, openDialog, settle } from "../posts/renderPosts";
import { ModerationPage } from "./ModerationPage";

afterEach(cleanup);

const [TAGGED, RIGHTS, DELETED] = fixtureReports as [
  (typeof fixtureReports)[number],
  (typeof fixtureReports)[number],
  (typeof fixtureReports)[number],
];
const QUEUE = "GET /api/moderation/reports";
const moderator = () => ({ ...memberSession(), role: "moderator" as const });
const decisionRoute = (id: string) =>
  `PUT /api/moderation/reports/${id}/decision`;
const queueCalls = (calls: TransportCall[]) =>
  calls.filter(
    (c) =>
      c.method === "GET" &&
      c.url.startsWith("/api/moderation/reports") &&
      !c.url.includes("/image"),
  );
const decisions = (calls: TransportCall[]) =>
  calls
    .filter((c) => c.method === "PUT")
    .map((c) => ({ url: c.url, body: JSON.parse(c.body as string) }));

type Reply = Response | Error | Promise<Response>;

/**
 * Переход на страницу после готовности сессии: стартовые чтения EpochScope
 * повторяет при подтверждении сессии (И9), а тесты считают запросы страницы.
 */
async function renderModeration(
  routes: Record<string, (call: TransportCall) => Reply>,
  options: { session?: object | (() => object); initial?: string } = {},
) {
  const router = createMemoryRouter(
    [
      {
        element: <SessionLayout />,
        children: [
          { index: true, element: <h1>Старт</h1> },
          { path: "moderation", element: <ModerationPage /> },
          { path: "login", element: <LoginPage /> },
          { path: "profile", element: <AccountPanel /> },
        ],
      },
    ],
    { initialEntries: ["/"] },
  );
  const testApi = createTestApi((call) => {
    const route = `${call.method} ${call.url}`;
    if (route === "GET /api/session")
      return json(
        200,
        (typeof options.session === "function"
          ? options.session()
          : options.session) ?? moderator(),
      );
    const own = routes[route];
    if (own) return own(call);
    return json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." });
  });
  render(
    <ApiProvider client={testApi.api}>
      <RouterProvider router={router} />
    </ApiProvider>,
  );
  await screen.findByRole("heading", { name: "Старт" });
  await act(settle);
  await act(() => router.navigate(options.initial ?? "/moderation"));
  return { router, ...testApi };
}

const page = (items: unknown[], nextCursor: string | null = null) =>
  json(200, { items, nextCursor });

async function openQueue(
  routes: Record<string, (call: TransportCall) => Reply> = {},
  items: unknown[] = [TAGGED, RIGHTS, DELETED],
) {
  const view = await renderModeration({
    [QUEUE]: () => page(items),
    ...routes,
  });
  await screen.findByRole("heading", { name: "Очередь жалоб" });
  await screen.findByRole("list", { name: "Обращения" });
  return view;
}

const item = (name: RegExp) => screen.getByRole("button", { name });
const reviewTitle = () =>
  within(screen.getByRole("region", { name: "Разбор жалобы" })).getByRole(
    "heading",
    { level: 2 },
  );
const confirmIn = () =>
  within(openDialog()!).getByRole("button", {
    name: "Подтвердить",
  }) as HTMLButtonElement;

describe("панель модератора: очередь", () => {
  it("загрузка, затем список и разбор первого обращения", async () => {
    const reply = deferred<Response>();
    await renderModeration({ [QUEUE]: () => reply.promise });
    await screen.findByText("Загружаем жалобы…");
    reply.resolve(page([TAGGED, RIGHTS]));
    await screen.findByRole("list", { name: "Обращения" });
    expect(screen.queryByText("Загружаем жалобы…")).toBeNull();
    expect(item(/Нерелевантный хэштег/).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(reviewTitle().textContent).toBe("Нерелевантный хэштег");
    const review = screen.getByRole("region", { name: "Разбор жалобы" });
    within(review).getByText(TAGGED.note!);
    within(review).getByText("Кот на созвоне");
    within(review).getByText("#созвон");
    within(review).getByText("#кот");
    within(review).getByText("Видна пользователям");
    expect(within(review).getByRole("img").getAttribute("src")).toBe(
      TAGGED.reviewImageUrl,
    );
  });

  it("источник и основание чужого материала, пояснение отсутствует", async () => {
    await openQueue();
    fireEvent.click(item(/Права на материал/));
    const review = screen.getByRole("region", { name: "Разбор жалобы" });
    within(review).getByText("Чужая работа");
    within(review).getByText("Архив автора");
    within(review).getByText("Разрешение автора");
    within(review).getByText("Пояснение отсутствует.");
  });

  it("пустая очередь", async () => {
    await renderModeration({ [QUEUE]: () => page([]) });
    await screen.findByText("Открытых жалоб нет");
    expect(screen.queryByRole("list", { name: "Обращения" })).toBeNull();
  });

  it("участник открывает /moderation напрямую: 403 — «Нет доступа», ни одного обращения, без запроса image", async () => {
    const { calls } = await renderModeration(
      { [QUEUE]: () => json(403, { code: "FORBIDDEN", message: "x" }) },
      { session: memberSession() },
    );
    await screen.findByRole("heading", { name: "Нет доступа" });
    await act(settle);
    expect(queueCalls(calls)).toHaveLength(1);
    expect(calls.some((c) => c.url.includes("/image"))).toBe(false);
    expect(screen.queryByRole("list", { name: "Обращения" })).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    expect(document.body.textContent).not.toContain(TAGGED.note!);
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
  });

  it("роль модератора в сессии не подменяет ответ сервера: 403 — «Нет доступа»", async () => {
    await renderModeration({
      [QUEUE]: () => json(403, { code: "FORBIDDEN", message: "x" }),
    });
    await screen.findByRole("heading", { name: "Нет доступа" });
  });

  it("гость: 401 — вход с возвратом на /moderation", async () => {
    const { router } = await renderModeration(
      { [QUEUE]: () => json(401, { code: "AUTH_REQUIRED", message: "x" }) },
      { session: guestSession() },
    );
    await screen.findByRole("heading", { name: "Вход" });
    expect(router.state.location.state).toEqual({ from: "/moderation" });
  });

  it("ошибка загрузки — «Повторить» загружает очередь", async () => {
    let attempt = 0;
    const { calls } = await renderModeration({
      [QUEUE]: () =>
        attempt++ === 0
          ? json(500, { code: "INTERNAL_ERROR", message: "x" })
          : page([TAGGED]),
    });
    await screen.findByText("Не удалось загрузить жалобы");
    click("Повторить");
    await screen.findByRole("list", { name: "Обращения" });
    expect(queueCalls(calls)).toHaveLength(2);
  });

  it("«Показать ещё» по nextCursor дописывает обращения", async () => {
    const { calls } = await renderModeration({
      [QUEUE]: () => page([TAGGED, RIGHTS], "from-2"),
      [`${QUEUE}?cursor=from-2`]: () => page([DELETED]),
    });
    await screen.findByRole("list", { name: "Обращения" });
    click("Показать ещё");
    await screen.findByRole("button", { name: /Иная причина/ });
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "Показать ещё" })).toBeNull();
    expect(queueCalls(calls).map((c) => c.url)).toEqual([
      "/api/moderation/reports",
      "/api/moderation/reports?cursor=from-2",
    ]);
  });

  it("выбор обращения переводит фокус к заголовку разбора", async () => {
    await openQueue();
    fireEvent.click(item(/Права на материал/));
    expect(reviewTitle().textContent).toBe("Права на материал");
    expect(document.activeElement).toBe(reviewTitle());
    expect(item(/Права на материал/).getAttribute("aria-pressed")).toBe("true");
  });

  it("служебных переключателей прототипа нет", async () => {
    await openQueue();
    expect(document.body.textContent).not.toMatch(
      /Инструменты тестирования|Симуляц|Состояние очереди/,
    );
    expect(document.querySelector("select")).toBeNull();
  });
});

describe("панель модератора: решения", () => {
  it.each([
    ["Оставить", "Оставить публикацию?", { action: "keep" }],
    ["Скрыть", "Скрыть публикацию?", { action: "hide" }],
  ])(
    "«%s» — подтверждение, PUT, обращение убрано, фокус на следующем",
    async (button, title, body) => {
      const { calls } = await openQueue({
        [decisionRoute(TAGGED.id)]: () => empty(204),
      });
      click(button);
      within(openDialog()!).getByRole("heading", { name: title });
      expect(decisions(calls)).toHaveLength(0);
      fireEvent.click(confirmIn());
      await screen.findByText("Решение принято. Обращение закрыто.");
      expect(openDialog()).toBeNull();
      expect(decisions(calls)).toEqual([
        { url: `/api/moderation/reports/${TAGGED.id}/decision`, body },
      ]);
      expect(
        screen.queryByRole("button", { name: /Нерелевантный/ }),
      ).toBeNull();
      expect(reviewTitle().textContent).toBe("Права на материал");
      // M1: событие close приходит позже эффекта фокуса.
      await act(settle);
      expect(document.activeElement).toBe(reviewTitle());
    },
  );

  it("«Снять тег»: без выбора тега подтверждение недоступно, затем remove_tag с тегом", async () => {
    const { calls } = await openQueue({
      [decisionRoute(TAGGED.id)]: () => empty(204),
    });
    click("Снять тег");
    const dialog = openDialog()!;
    within(dialog).getByRole("heading", { name: "Снять тег" });
    expect(confirmIn().disabled).toBe(true);
    fireEvent.click(confirmIn());
    await act(settle);
    expect(decisions(calls)).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("radio", { name: "#кот" }));
    expect(confirmIn().disabled).toBe(false);
    fireEvent.click(confirmIn());
    await screen.findByText("Решение принято. Обращение закрыто.");
    expect(decisions(calls)[0]!.body).toEqual({
      action: "remove_tag",
      tag: "кот",
    });
  });

  it("без активных тегов «Снять тег» нет", async () => {
    await openQueue();
    fireEvent.click(item(/Права на материал/));
    expect(screen.queryByRole("button", { name: "Снять тег" })).toBeNull();
    screen.getByRole("button", { name: "Скрыть" });
  });

  it("M4: скрытая публикация — «Оставить» и «Снять тег», без «Скрыть»", async () => {
    await openQueue({}, [{ ...TAGGED, state: "hidden" }]);
    screen.getByText("Скрыта модератором");
    screen.getByRole("button", { name: "Оставить" });
    screen.getByRole("button", { name: "Снять тег" });
    expect(screen.queryByRole("button", { name: "Скрыть" })).toBeNull();
  });

  it("M2: загруженные разобраны, есть nextCursor — «Показать ещё» и фокус на заголовке очереди", async () => {
    await renderModeration({
      [QUEUE]: () => page([TAGGED, RIGHTS], "from-2"),
      [`${QUEUE}?cursor=from-2`]: () => page([DELETED]),
      [decisionRoute(TAGGED.id)]: () => empty(204),
      [decisionRoute(RIGHTS.id)]: () => empty(204),
    });
    await screen.findByRole("list", { name: "Обращения" });
    for (const reason of ["Нерелевантный хэштег", "Права на материал"]) {
      expect(reviewTitle().textContent).toBe(reason);
      click("Оставить");
      fireEvent.click(confirmIn());
      await act(settle);
    }
    screen.getByText("Загруженные обращения разобраны");
    expect(screen.queryByText("Открытых жалоб нет")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Очередь жалоб" }),
    );
    click("Показать ещё");
    await screen.findByRole("button", { name: /Иная причина/ });
    expect(reviewTitle().textContent).toBe("Иная причина");
  });

  it("«Отмена» закрывает диалог и возвращает фокус на кнопку решения", async () => {
    const { calls } = await openQueue();
    click("Скрыть");
    click("Отмена");
    expect(openDialog()).toBeNull();
    await act(settle);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Скрыть" }),
    );
    // Escape: браузер закрывает диалог сам, затем событие close.
    click("Оставить");
    act(() => openDialog()!.close());
    await act(settle);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Оставить" }),
    );
    expect(decisions(calls)).toHaveLength(0);
  });

  it("409 — сообщение и обновлённая очередь", async () => {
    let attempt = 0;
    const { calls } = await renderModeration({
      [QUEUE]: () =>
        attempt++ === 0 ? page([TAGGED, RIGHTS]) : page([RIGHTS]),
      [decisionRoute(TAGGED.id)]: () =>
        json(409, { code: "CONFLICT", message: "x" }),
    });
    await screen.findByRole("list", { name: "Обращения" });
    click("Оставить");
    fireEvent.click(confirmIn());
    await screen.findByText(
      "Обращение уже изменилось или рассмотрено. Очередь обновлена.",
    );
    expect(openDialog()).toBeNull();
    expect(queueCalls(calls)).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /Нерелевантный/ })).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    await act(settle);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Очередь жалоб" }),
    );
  });

  it("M3: очередь не обновилась после 409 — «Не удалось обновить очередь» и «Повторить»", async () => {
    let attempt = 0;
    await renderModeration({
      [QUEUE]: () =>
        [
          () => page([TAGGED, RIGHTS]),
          () => json(500, { code: "INTERNAL_ERROR", message: "x" }),
          () => page([RIGHTS]),
        ][attempt++]!(),
      [decisionRoute(TAGGED.id)]: () =>
        json(409, { code: "CONFLICT", message: "x" }),
    });
    await screen.findByRole("list", { name: "Обращения" });
    click("Оставить");
    fireEvent.click(confirmIn());
    await screen.findByText("Не удалось обновить очередь");
    expect(screen.queryByText(/Очередь обновлена/)).toBeNull();
    click("Повторить");
    await screen.findByText(
      "Обращение уже изменилось или рассмотрено. Очередь обновлена.",
    );
    expect(screen.queryByText("Не удалось обновить очередь")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("404 — обновление очереди", async () => {
    const { calls } = await openQueue({
      [decisionRoute(TAGGED.id)]: () =>
        json(404, { code: "NOT_FOUND", message: "x" }),
    });
    click("Скрыть");
    fireEvent.click(confirmIn());
    await screen.findByText(
      "Обращение уже изменилось или рассмотрено. Очередь обновлена.",
    );
    expect(queueCalls(calls)).toHaveLength(2);
  });

  it("403 — «Нет доступа» в диалоге", async () => {
    await openQueue({
      [decisionRoute(TAGGED.id)]: () =>
        json(403, { code: "FORBIDDEN", message: "x" }),
    });
    click("Оставить");
    fireEvent.click(confirmIn());
    await within(openDialog()!).findByText("Нет доступа к модерации.");
  });

  it("неизвестный исход — «Повторить» с тем же решением, выбор тега заблокирован", async () => {
    let attempt = 0;
    const { calls } = await openQueue({
      [decisionRoute(TAGGED.id)]: () =>
        attempt++ === 0 ? networkFailure() : empty(204),
    });
    click("Снять тег");
    const dialog = openDialog()!;
    fireEvent.click(within(dialog).getByRole("radio", { name: "#созвон" }));
    fireEvent.click(confirmIn());
    await within(dialog).findByText(/Ответ не получен/);
    expect(
      (within(dialog).getByRole("radio", { name: "#кот" }) as HTMLInputElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Повторить" }));
    await screen.findByText("Решение принято. Обращение закрыто.");
    const [first, second] = decisions(calls);
    expect(second).toEqual(first);
    expect(first!.body).toEqual({ action: "remove_tag", tag: "созвон" });
  });

  it("удалённый мем: только закрытие (keep), без изображения", async () => {
    const { calls } = await openQueue(
      { [decisionRoute(DELETED.id)]: () => empty(204) },
      [DELETED],
    );
    const review = screen.getByRole("region", { name: "Разбор жалобы" });
    within(review).getByText("Публикация удалена автором и недоступна.");
    expect(within(review).queryByRole("img")).toBeNull();
    expect(screen.queryByRole("button", { name: "Оставить" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Снять тег" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Скрыть" })).toBeNull();
    click("Закрыть обращение");
    within(openDialog()!).getByRole("heading", { name: "Закрыть обращение?" });
    fireEvent.click(confirmIn());
    await screen.findByText("Открытых жалоб нет");
    expect(decisions(calls)[0]!.body).toEqual({ action: "keep" });
    // Очередь пуста — фокус на её заголовке.
    await act(settle);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Очередь жалоб" }),
    );
  });

  it("решение по последнему в списке — фокус на предыдущем оставшемся", async () => {
    await openQueue({ [decisionRoute(RIGHTS.id)]: () => empty(204) }, [
      TAGGED,
      RIGHTS,
    ]);
    fireEvent.click(item(/Права на материал/));
    click("Оставить");
    fireEvent.click(confirmIn());
    await screen.findByText("Решение принято. Обращение закрыто.");
    expect(reviewTitle().textContent).toBe("Нерелевантный хэштег");
    await act(settle);
    expect(document.activeElement).toBe(reviewTitle());
  });
});

describe("ревью N2: диалог решения во время отправки", () => {
  it("PUT в полёте: Escape, «Отмена» и «Закрыть» не закрывают диалог; после 204 — закрыт", async () => {
    const put = deferred<Response>();
    const { calls } = await openQueue({
      [decisionRoute(TAGGED.id)]: () => put.promise,
    });
    click("Скрыть");
    fireEvent.click(confirmIn());
    await act(settle);
    const dialog = openDialog()!;
    // Escape в браузере: cancel, без preventDefault — закрытие.
    const cancel = new Event("cancel", { cancelable: true });
    act(() => void dialog.dispatchEvent(cancel));
    if (!cancel.defaultPrevented) act(() => dialog.close());
    await act(settle);
    expect(openDialog()).toBe(dialog);
    for (const name of ["Отмена", "Закрыть"]) {
      fireEvent.click(within(dialog).getByRole("button", { name }));
      await act(settle);
      expect(openDialog()).toBe(dialog);
    }
    expect(decisions(calls)).toHaveLength(1);
    put.resolve(empty(204) as Response);
    await screen.findByText("Решение принято. Обращение закрыто.");
    expect(openDialog()).toBeNull();
  });
});

describe("R2: отказ чтения очереди при открытом диалоге", () => {
  it.each([403, 401])(
    "очередь из кеша, диалог «Снять тег» открыт, актуализация вернула %i — диалог закрыт, тегов и действий нет",
    async (code) => {
      let attempt = 0;
      const refresh = deferred<Response>();
      // 401 — сессия истекла: GET /session после него отвечает гостю.
      let expired = false;
      const { router, calls } = await renderModeration(
        { [QUEUE]: () => (attempt++ === 0 ? page([TAGGED]) : refresh.promise) },
        { session: () => (expired ? guestSession() : moderator()) },
      );
      await screen.findByRole("list", { name: "Обращения" });
      // Повторный вход в экран: кешированная очередь видна, идёт актуализация.
      await act(() => router.navigate("/profile"));
      await act(() => router.navigate("/moderation"));
      await screen.findByRole("list", { name: "Обращения" });
      expect(queueCalls(calls)).toHaveLength(2);
      click("Снять тег");
      expect(openDialog()).not.toBeNull();

      expired = code === 401;
      refresh.resolve(json(code, { code: "X", message: "x" }));
      await act(settle);
      expect(openDialog()).toBeNull();
      expect(document.querySelector("dialog")?.textContent ?? "").toBe("");
      expect(screen.queryByRole("radio", { name: "#кот" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Подтвердить" })).toBeNull();
      expect(document.body.textContent).not.toContain("#созвон");
      expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    },
  );
});

describe("ссылка «Модерация» на /profile", () => {
  it("модератор видит ссылку, участник — нет", async () => {
    await renderModeration({}, { initial: "/profile" });
    const link = await screen.findByRole("link", { name: "Модерация" });
    expect(link.getAttribute("href")).toBe("/moderation");
    cleanup();
    await renderModeration(
      {},
      { initial: "/profile", session: memberSession() },
    );
    await screen.findByRole("button", { name: "Выйти" });
    expect(screen.queryByRole("link", { name: "Модерация" })).toBeNull();
  });
});
