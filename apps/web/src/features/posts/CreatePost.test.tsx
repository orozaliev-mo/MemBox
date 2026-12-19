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
import {
  json,
  memberSession,
  networkFailure,
  type TransportCall,
} from "../../test/mockTransport";
import { type } from "../accounts/renderAccounts";
import {
  OWN,
  animals,
  click,
  isRoute,
  openDialog,
  renderPosts,
  server,
  settle,
  work,
} from "./renderPosts";

afterEach(cleanup);

const posts = (calls: TransportCall[]) =>
  calls.filter((c) => isRoute(c, "POST /api/posts"));
const png = (size = 4) =>
  new File([new Uint8Array(size)], "kot.png", { type: "image/png" });

async function openCreate(respond = server()) {
  const view = renderPosts("/", respond);
  await waitFor(() => expect(view.api.getSession().status).toBe("ready"));
  click("Создать");
  await screen.findByRole("heading", { name: "Новая публикация" });
  await screen.findByRole("button", { name: work!.name });
  return view;
}

function chooseFile(file: File) {
  fireEvent.change(screen.getByLabelText("Изображение"), {
    target: { files: [file] },
  });
}

/** Корректная форма чужой работы с двумя категориями. */
function fillForeign(file = png()) {
  chooseFile(file);
  click(work!.name);
  click(animals!.name);
  type("Подпись", "Кот на созвоне");
  type("Хэштеги", "Кот, #кот пятница");
  fireEvent.click(screen.getByLabelText("Чужая работа"));
  type("Источник", "Архив автора");
  type("Основание для использования", "Разрешение автора");
}

describe("новая публикация", () => {
  it("обязательные поля: изображение, категория, чья работа; у чужой — источник и основание", async () => {
    const { calls } = await openCreate();
    click("Опубликовать");
    await screen.findByText("Выберите изображение.");
    screen.getByText("Выберите хотя бы одну категорию.");
    screen.getByText("Укажите, чья это работа.");
    fireEvent.click(screen.getByLabelText("Чужая работа"));
    click("Опубликовать");
    await screen.findByText("Укажите источник.");
    screen.getByText("Укажите основание для использования.");
    expect(posts(calls)).toHaveLength(0);
  });

  it("файл больше 8 МиБ не отправляется", async () => {
    const { calls } = await openCreate();
    fillForeign(png(8_388_609));
    click("Опубликовать");
    await screen.findByText("Файл больше 8 МиБ.");
    expect(posts(calls)).toHaveLength(0);
  });

  it("multipart: metadata — JSON application/json, image — файл; затем страница мема", async () => {
    const file = png();
    const { calls, router } = await openCreate(
      server({ routes: { "POST /api/posts": () => json(201, OWN) } }),
    );
    fillForeign(file);
    click("Опубликовать");
    await screen.findByRole("heading", { name: "Просмотр мема" });
    expect(router.state.location.pathname).toBe(OWN.sharePath);
    expect(posts(calls)).toHaveLength(1);
    const body = posts(calls)[0]!.body as FormData;
    expect([...body.keys()]).toEqual(["metadata", "image"]);
    const metadata = body.get("metadata") as Blob;
    expect(metadata.type).toBe("application/json");
    expect(
      JSON.parse(
        await new Promise<string>((resolve) => {
          // В jsdom у Blob нет text().
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.readAsText(metadata);
        }),
      ),
    ).toEqual({
      categoryIds: [work!.id, animals!.id],
      caption: "Кот на созвоне",
      tags: ["Кот", "пятница"],
      ownWork: false,
      source: "Архив автора",
      usageBasis: "Разрешение автора",
    });
    expect(body.get("image")).toBe(file);
    expect(openDialog()).toBeNull();
  });

  it.each([
    [413, {}, "Файл больше 8 МиБ."],
    [415, {}, "Поддерживаются JPEG, PNG и WebP."],
    [
      422,
      { field: "image" },
      "Файл повреждён, анимирован или больше 20 млн пикселей.",
    ],
    [422, { field: "metadata.source" }, "Укажите источник."],
  ])("%i %j: причина у поля, форма сохранена", async (status, extra, text) => {
    const { calls } = await openCreate(
      server({
        routes: {
          "POST /api/posts": () =>
            json(status, { code: "INVALID", message: "", ...extra }),
        },
      }),
    );
    fillForeign();
    click("Опубликовать");
    await screen.findByText(text);
    expect(openDialog()).not.toBeNull();
    expect((screen.getByLabelText("Подпись") as HTMLInputElement).value).toBe(
      "Кот на созвоне",
    );
    expect(
      screen
        .getByRole("button", { name: animals!.name })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect((screen.getByLabelText("Источник") as HTMLInputElement).value).toBe(
      "Архив автора",
    );
    expect(posts(calls)).toHaveLength(1);
  });

  it("неизвестный исход: форма сохранена, ссылка на профиль, повтор только по нажатию", async () => {
    const { calls } = await openCreate(
      server({ routes: { "POST /api/posts": () => networkFailure() } }),
    );
    fillForeign();
    click("Опубликовать");
    await screen.findByText(/Публикация могла появиться/);
    const link = screen.getByRole("link", { name: /профиль/ });
    expect(link.getAttribute("href")).toBe("/profile");
    expect(link.getAttribute("target")).toBe("_blank");
    await act(settle);
    expect(posts(calls)).toHaveLength(1);
    expect((screen.getByLabelText("Подпись") as HTMLInputElement).value).toBe(
      "Кот на созвоне",
    );
    click("Опубликовать");
    await waitFor(() => expect(posts(calls)).toHaveLength(2));
  });
});

describe("P2: 401 при том же участнике", () => {
  it("сессия после перечитывания — тот же участник: форма и файл на месте, перехода нет", async () => {
    const { calls, router } = await openCreate(
      server({
        routes: {
          "POST /api/posts": () =>
            json(401, { code: "AUTH_REQUIRED", message: "" }),
        },
      }),
    );
    fillForeign();
    click("Опубликовать");
    await screen.findByText("Сессия устарела. Повторите действие.");
    await act(settle);
    expect(router.state.location.pathname).toBe("/");
    expect(openDialog()).not.toBeNull();
    expect((screen.getByLabelText("Подпись") as HTMLInputElement).value).toBe(
      "Кот на созвоне",
    );
    screen.getByText(/Выбран файл: kot\.png/);
    expect(posts(calls)).toHaveLength(1);
  });
});

describe("гость: возврат к форме через намерение create", () => {
  it("«Создать» → вход → снова лента с открытым диалогом, без POST; «Назад»/«Вперёд» не открывают его", async () => {
    let member = false;
    const respond = server();
    const { calls, router } = renderPosts("/", (call) => {
      if (isRoute(call, "GET /api/session") && !member)
        return server({ member: false })(call);
      if (isRoute(call, "POST /api/session")) {
        member = true;
        return json(200, memberSession());
      }
      return respond(call);
    });
    await screen.findByRole("button", { name: "Создать" });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Создать" })).toBeTruthy(),
    );
    await act(settle);
    click("Создать");
    await screen.findByRole("heading", { name: "Вход" });
    type("Почта", "member@example.com");
    type("Пароль", "пароль");
    click("Войти");
    await screen.findByRole("heading", { name: "Новая публикация" });
    expect(router.state.location.pathname).toBe("/");
    expect(openDialog()).not.toBeNull();
    // Намерения в записи нет, только метка для ленты (ADR MB-205).
    expect(router.state.location.state).toEqual({ resumed: true });
    await act(settle);
    expect(posts(calls)).toHaveLength(0);

    click("Закрыть");
    expect(openDialog()).toBeNull();
    // P6: фокус возвращается на «Создать», а не в main.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Создать" }),
    );
    await act(() => router.navigate(-1));
    await act(settle);
    expect(openDialog()).toBeNull();
    await act(() => router.navigate(1));
    await act(settle);
    expect(openDialog()).toBeNull();
    expect(posts(calls)).toHaveLength(0);
  });

  it("уже вошедший на /login с намерением create: панель подтверждения, затем диалог", async () => {
    const { calls } = renderPosts(
      { pathname: "/login", state: { intent: { type: "create" }, from: "/" } },
      server(),
    );
    await screen.findByText(
      "Вы вошли как @tester. Создать публикацию от этого аккаунта?",
    );
    expect(openDialog()).toBeNull();
    click("Продолжить");
    const dialog = await screen.findByRole("heading", {
      name: "Новая публикация",
    });
    expect(within(openDialog()!).getByText(dialog.textContent!)).toBeTruthy();
    expect(posts(calls)).toHaveLength(0);
  });
});
