// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RequestNotSentError } from "../../api/errors";
import { fixturePost } from "../../api/fixtures/catalog";
import {
  empty,
  guestSession,
  json,
  memberSession,
  networkFailure,
  type TransportCall,
} from "../../test/mockTransport";
import { schemaErrors } from "../../test/openapiSchema";
import { type } from "../accounts/renderAccounts";
import {
  OWN,
  click,
  isRoute,
  openDialog,
  renderPosts,
  server,
  settle,
} from "../posts/renderPosts";

afterEach(cleanup);

const POST_URL = `/api/posts/${fixturePost.id}`;
const REPORT = `POST ${POST_URL}/reports`;
const reports = (calls: TransportCall[]) =>
  calls.filter((c) => isRoute(c, REPORT));
const body = (call: TransportCall) =>
  JSON.parse(call.body as string) as Record<string, unknown>;
const receipt = () => json(201, { id: "00000000-0000-4000-8000-0000000000f1" });

type Routes = NonNullable<Parameters<typeof server>[0]>["routes"];

function respond(routes: Routes = {}, member = true) {
  return server({
    member,
    routes: { [`GET ${POST_URL}`]: () => json(200, fixturePost), ...routes },
  });
}

async function openPage(respondTo = respond()) {
  const view = renderPosts(`/posts/${fixturePost.id}`, respondTo);
  await screen.findByRole("img");
  await act(settle);
  return view;
}

async function openForm(routes: Routes = {}) {
  const view = await openPage(respond(routes));
  click("Пожаловаться");
  await screen.findByRole("heading", { name: "Пожаловаться на мем" });
  return view;
}

const radio = (name: string) =>
  screen.getByRole("radio", { name }) as HTMLInputElement;
const note = () => screen.getByLabelText(/Пояснение/) as HTMLInputElement;
const send = () => click("Отправить жалобу");

describe("форма жалобы на странице мема", () => {
  it("пять причин из справочника; без причины — ошибка, фокус на причине, без запроса", async () => {
    const { calls } = await openForm();
    for (const name of [
      "Травля или угрозы",
      "Личные данные",
      "Права на материал",
      "Нерелевантный хэштег",
      "Иная причина",
    ])
      radio(name);
    send();
    await act(settle);
    screen.getByText("Выберите причину жалобы.");
    expect(document.activeElement).toBe(radio("Травля или угрозы"));
    expect(reports(calls)).toHaveLength(0);
  });

  it("отправка без пояснения: ReportInput без note, подтверждение в том же диалоге", async () => {
    const { calls } = await openForm({ [REPORT]: receipt });
    fireEvent.click(radio("Нерелевантный хэштег"));
    send();
    await screen.findByRole("heading", { name: "Жалоба отправлена" });
    const dialog = openDialog();
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain("Обращение принято");
    const [call] = reports(calls);
    expect(reports(calls)).toHaveLength(1);
    expect(schemaErrors("ReportInput", body(call!))).toEqual([]);
    expect(body(call!)).toEqual({
      requestKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
      reason: "irrelevant_tag",
    });
    click("Готово");
    expect(openDialog()).toBeNull();
    await act(settle);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Пожаловаться" }),
    );
  });

  it("неизвестный исход: поля заблокированы, «Повторить» отправляет те же данные с тем же requestKey", async () => {
    let attempt = 0;
    const { calls } = await openForm({
      [REPORT]: () => (attempt++ === 0 ? networkFailure() : receipt()),
    });
    fireEvent.click(radio("Иная причина"));
    type("Пояснение (необязательно)", "  Проверьте подпись.  ");
    send();
    await screen.findByText(/Ответ не получен/);
    expect(radio("Иная причина").disabled).toBe(true);
    expect(radio("Травля или угрозы").disabled).toBe(true);
    expect(note().readOnly).toBe(true);
    click("Повторить");
    await screen.findByRole("heading", { name: "Жалоба отправлена" });
    const [first, second] = reports(calls).map(body);
    expect(reports(calls)).toHaveLength(2);
    expect(second).toEqual(first);
    expect(first).toMatchObject({
      reason: "other",
      note: "Проверьте подпись.",
    });
    expect(new Set(reports(calls).map((c) => body(c).requestKey)).size).toBe(1);
  });

  it.each([
    [
      "повтор не отправлен (RequestNotSentError)",
      "Запрос не отправлен. Повторите действие.",
    ],
    ["повтор получил 429", "Слишком много попыток. Повторите через 1 с."],
  ])(
    "R1: потеря ответа, затем %s — следующий повтор с исходным ключом и данными",
    async (kind, text) => {
      let attempt = 0;
      const { api, calls } = await openForm({
        [REPORT]: () =>
          attempt++ === 0
            ? networkFailure()
            : kind.includes("429") && attempt === 2
              ? new Response(
                  JSON.stringify({ code: "RATE_LIMITED", message: "x" }),
                  {
                    status: 429,
                    headers: {
                      "Content-Type": "application/json",
                      "Retry-After": "1",
                    },
                  },
                )
              : receipt(),
      });
      if (kind.includes("RequestNotSentError")) {
        const post = api.post.bind(api);
        let call = 0;
        vi.spyOn(api, "post").mockImplementation((...args) =>
          call++ === 1
            ? Promise.reject(new RequestNotSentError({ cause: "session" }))
            : post(...args),
        );
      }
      fireEvent.click(radio("Иная причина"));
      type("Пояснение (необязательно)", "Проверьте подпись.");
      send();
      await screen.findByText(/Ответ не получен/);
      click("Повторить");
      await screen.findByText(text);
      // Исход первой отправки всё ещё неизвестен: данные и ключ сохранены.
      expect(radio("Иная причина").disabled).toBe(true);
      expect(note().readOnly).toBe(true);
      // Retry-After соблюдается.
      await act(() => new Promise((resolve) => setTimeout(resolve, 1050)));
      click("Повторить");
      await screen.findByRole("heading", { name: "Жалоба отправлена" });
      const sentBodies = reports(calls).map(body);
      expect(new Set(sentBodies.map((b) => JSON.stringify(b))).size).toBe(1);
      expect(sentBodies[0]).toMatchObject({
        reason: "other",
        note: "Проверьте подпись.",
      });
    },
  );

  it.each([
    [
      "500 с телом Error",
      () => json(500, { code: "INTERNAL_ERROR", message: "x" }),
    ],
    ["503 без тела", () => empty(503)],
    ["вторая потеря ответа", () => networkFailure()],
  ])(
    "R1: потеря ответа, повтор — %s: ключ и данные сохраняются до 201",
    async (_, second) => {
      let attempt = 0;
      const { calls } = await openForm({
        [REPORT]: () => [networkFailure, second, receipt][attempt++]!(),
      });
      fireEvent.click(radio("Иная причина"));
      type("Пояснение (необязательно)", "Проверьте подпись.");
      send();
      await screen.findByText(/Ответ не получен/);
      click("Повторить");
      await waitFor(() => expect(reports(calls)).toHaveLength(2));
      await act(settle);
      expect(radio("Иная причина").disabled).toBe(true);
      expect(note().readOnly).toBe(true);
      click("Повторить");
      await screen.findByRole("heading", { name: "Жалоба отправлена" });
      const sentBodies = reports(calls).map(body);
      expect(sentBodies).toHaveLength(3);
      expect(new Set(sentBodies.map((b) => JSON.stringify(b))).size).toBe(1);
    },
  );

  it("R1: потеря ответа, повтор — 201: ключ сброшен, новая жалоба с новым ключом", async () => {
    let attempt = 0;
    const { calls } = await openForm({
      [REPORT]: () => (attempt++ === 0 ? networkFailure() : receipt()),
    });
    fireEvent.click(radio("Иная причина"));
    send();
    await screen.findByText(/Ответ не получен/);
    click("Повторить");
    await screen.findByRole("heading", { name: "Жалоба отправлена" });
    click("Готово");
    await act(settle);
    click("Пожаловаться");
    fireEvent.click(
      await screen.findByRole("radio", { name: "Личные данные" }),
    );
    send();
    await screen.findByRole("heading", { name: "Жалоба отправлена" });
    const [first, retry, next] = reports(calls).map(body);
    expect(retry).toEqual(first);
    expect(next!.requestKey).not.toBe(first!.requestKey);
  });

  it("R1: первая отправка отклонена (429) — после ожидания новая отправка с новым ключом", async () => {
    let attempt = 0;
    const { calls } = await openForm({
      [REPORT]: () =>
        attempt++ === 0
          ? new Response(
              JSON.stringify({ code: "RATE_LIMITED", message: "x" }),
              {
                status: 429,
                headers: {
                  "Content-Type": "application/json",
                  "Retry-After": "1",
                },
              },
            )
          : receipt(),
    });
    fireEvent.click(radio("Иная причина"));
    send();
    await screen.findByText("Слишком много попыток. Повторите через 1 с.");
    expect(radio("Иная причина").disabled).toBe(false);
    await act(() => new Promise((resolve) => setTimeout(resolve, 1050)));
    send();
    await screen.findByRole("heading", { name: "Жалоба отправлена" });
    const [first, second] = reports(calls).map(body);
    expect(second!.requestKey).not.toBe(first!.requestKey);
  });

  it("новая жалоба после подтверждения — с новым ключом", async () => {
    const { calls } = await openForm({ [REPORT]: receipt });
    fireEvent.click(radio("Травля или угрозы"));
    send();
    await screen.findByRole("heading", { name: "Жалоба отправлена" });
    click("Готово");
    // Событие close приходит отдельной задачей, раньше следующего клика.
    await act(settle);
    click("Пожаловаться");
    await screen.findByRole("heading", { name: "Пожаловаться на мем" });
    expect(radio("Травля или угрозы").checked).toBe(false);
    fireEvent.click(radio("Личные данные"));
    send();
    await screen.findByRole("heading", { name: "Жалоба отправлена" });
    const [first, second] = reports(calls).map(body);
    expect(second!.requestKey).not.toBe(first!.requestKey);
  });

  it.each([
    [404, "Публикация уже недоступна."],
    [
      409,
      "Жалоба с этим ключом уже принята с другими данными. Отправьте форму ещё раз.",
    ],
    [403, "Нет прав на это действие."],
    [422, "Проверьте данные формы."],
  ])(
    "ответ %i — понятное сообщение, поля снова доступны",
    async (status, text) => {
      await openForm({
        [REPORT]: () => json(status, { code: "X", message: "server text" }),
      });
      fireEvent.click(radio("Права на материал"));
      send();
      await screen.findByText(text);
      expect(radio("Права на материал").disabled).toBe(false);
      expect(screen.queryByText("server text")).toBeNull();
    },
  );

  it("429 с Retry-After: ожидание и недоступная отправка", async () => {
    await openForm({
      [REPORT]: () =>
        new Response(JSON.stringify({ code: "RATE_LIMITED", message: "x" }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "30" },
        }),
    });
    fireEvent.click(radio("Права на материал"));
    send();
    await screen.findByText("Слишком много попыток. Повторите через 30 с.");
    expect(
      (
        screen.getByRole("button", {
          name: "Отправить жалобу",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("своя публикация — без «Пожаловаться»", async () => {
    renderPosts(`/posts/${OWN.id}`, server());
    await screen.findByRole("button", { name: "Изменить" });
    expect(screen.queryByRole("button", { name: "Пожаловаться" })).toBeNull();
  });

  it("служебных переключателей прототипа нет", async () => {
    await openForm();
    expect(document.body.textContent).not.toMatch(
      /Инструменты тестирования|Симуляц|Роль/,
    );
  });
});

describe("ревью N1: состояние страницы мема по ID публикации", () => {
  it("жалоба на A с потерянным ответом → переход на B: форма закрыта, у B свой ключ и postId", async () => {
    const B = {
      ...fixturePost,
      id: "00000000-0000-4000-8000-0000000000c2",
      caption: "Мем Б",
    };
    const { router, calls } = renderPosts(
      `/posts/${B.id}`,
      respond({
        [`GET /api/posts/${B.id}`]: () => json(200, B),
        [REPORT]: () => networkFailure(),
        [`POST /api/posts/${B.id}/reports`]: () => receipt(),
      }),
    );
    await screen.findByRole("img", { name: "Мем Б" });
    // A после B: при возврате на B страница берёт его из кеша.
    await act(() => router.navigate(`/posts/${fixturePost.id}`));
    await screen.findByRole("img", { name: fixturePost.caption });
    await act(settle);
    click("Пожаловаться");
    fireEvent.click(radio("Иная причина"));
    send();
    await screen.findByText(/Ответ не получен/);
    await act(() => router.navigate(`/posts/${B.id}`));
    await screen.findByRole("img", { name: "Мем Б" });
    await act(settle);
    expect(openDialog()).toBeNull();
    click("Пожаловаться");
    expect(radio("Иная причина").disabled).toBe(false);
    expect(radio("Иная причина").checked).toBe(false);
    fireEvent.click(radio("Травля или угрозы"));
    send();
    await screen.findByRole("heading", { name: "Жалоба отправлена" });
    const all = calls.filter(
      (c) => c.method === "POST" && c.url.endsWith("/reports"),
    );
    expect(all.map((c) => c.url)).toEqual([
      `${POST_URL}/reports`,
      `/api/posts/${B.id}/reports`,
    ]);
    expect(body(all[1]!).requestKey).not.toBe(body(all[0]!).requestKey);
  });
});

describe("гость: возврат к форме через намерение report", () => {
  it("«Пожаловаться» → вход → форма для того же мема без отправки; «Назад»/«Вперёд» её не открывают", async () => {
    let member = false;
    const base = respond({}, true);
    const { calls, router } = renderPosts(
      `/posts/${fixturePost.id}`,
      (call) => {
        if (isRoute(call, "GET /api/session") && !member)
          return json(200, guestSession());
        if (isRoute(call, "POST /api/session")) {
          member = true;
          return json(200, memberSession());
        }
        return base(call);
      },
    );
    await screen.findByRole("img");
    await act(settle);
    click("Пожаловаться");
    await screen.findByRole("heading", { name: "Вход" });
    type("Почта", "member@example.com");
    type("Пароль", "пароль");
    click("Войти");
    await screen.findByRole("heading", { name: "Пожаловаться на мем" });
    expect(router.state.location.pathname).toBe(`/posts/${fixturePost.id}`);
    expect(router.state.location.state).toBeNull();
    await act(settle);
    expect(reports(calls)).toHaveLength(0);

    click("Закрыть");
    expect(openDialog()).toBeNull();
    await act(settle);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Пожаловаться" }),
    );
    await act(() => router.navigate(-1));
    await act(settle);
    expect(openDialog()).toBeNull();
    await act(() => router.navigate(1));
    await act(settle);
    expect(openDialog()).toBeNull();
    expect(reports(calls)).toHaveLength(0);
  });

  it("A7: форма проверяет сессию сама — после перезагрузки (другая эпоха) участник видит форму, гость — нет", async () => {
    const state = {
      resume: { type: "report", postId: fixturePost.id },
      epoch: 999,
    };
    const member = renderPosts(
      { pathname: `/posts/${fixturePost.id}`, state },
      respond(),
    );
    await screen.findByRole("heading", { name: "Пожаловаться на мем" });
    member.router.dispose();
    cleanup();

    const guest = renderPosts(
      { pathname: `/posts/${fixturePost.id}`, state },
      respond({}, false),
    );
    await screen.findByRole("img");
    await act(settle);
    expect(openDialog()).toBeNull();
    expect(reports(guest.calls)).toHaveLength(0);
  });

  it("намерение для другого мема форму не открывает", async () => {
    renderPosts(
      {
        pathname: `/posts/${fixturePost.id}`,
        state: { resume: { type: "report", postId: OWN.id }, epoch: 1 },
      },
      respond(),
    );
    await screen.findByRole("img");
    await act(settle);
    expect(openDialog()).toBeNull();
  });

  it("401 при отправке и сессия гостя: вход с намерением report и возвратом", async () => {
    let member = true;
    const base = respond();
    const { router } = renderPosts(`/posts/${fixturePost.id}`, (call) => {
      if (isRoute(call, "GET /api/session"))
        return json(200, member ? memberSession() : guestSession());
      if (isRoute(call, REPORT)) {
        member = false;
        return json(401, { code: "AUTH_REQUIRED", message: "x" });
      }
      return base(call);
    });
    await screen.findByRole("img");
    await act(settle);
    click("Пожаловаться");
    fireEvent.click(await screen.findByRole("radio", { name: "Иная причина" }));
    send();
    await screen.findByRole("heading", { name: "Вход" });
    expect(router.state.location.state).toEqual({
      intent: { type: "report", postId: fixturePost.id },
      from: `/posts/${fixturePost.id}`,
    });
  });
});
