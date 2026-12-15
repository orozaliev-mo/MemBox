import { describe, expect, it } from "vitest";
import {
  draftErrors,
  mergeDraft,
  parseTags,
  toMetadata,
  type Draft,
} from "./post";

const draft = (patch: Partial<Draft> = {}): Draft => ({
  categoryIds: ["c1"],
  caption: "",
  tags: "",
  ownWork: true,
  source: "",
  usageBasis: "",
  ...patch,
});

describe("теги", () => {
  it("разделение, ведущий #, повторы без учёта регистра — регистр первого варианта", () => {
    expect(parseTags("Кот, #кот КОТ пятница")).toEqual(["Кот", "пятница"]);
    expect(parseTags("  ##созвон,,  ,#  ")).toEqual(["созвон"]);
    expect(parseTags("")).toEqual([]);
  });
});

describe("метаданные", () => {
  it("своя работа: полный набор, пустая подпись — null, источника нет", () => {
    expect(
      toMetadata(draft({ caption: "  ", tags: "a b", source: "x" })),
    ).toEqual({
      categoryIds: ["c1"],
      caption: null,
      tags: ["a", "b"],
      ownWork: true,
      source: null,
      usageBasis: null,
    });
  });

  it("чужая работа: источник и основание обрезаются", () => {
    expect(
      toMetadata(
        draft({
          ownWork: false,
          caption: " Кот ",
          source: " Архив ",
          usageBasis: " Разрешение ",
        }),
      ),
    ).toMatchObject({
      caption: "Кот",
      source: "Архив",
      usageBasis: "Разрешение",
    });
  });

  it("обязательные поля: категория, чья работа, источник и основание чужой", () => {
    expect(draftErrors(draft({ categoryIds: [], ownWork: null }))).toEqual({
      categoryIds: "Выберите хотя бы одну категорию.",
      ownWork: "Укажите, чья это работа.",
    });
    expect(
      draftErrors(draft({ ownWork: false, source: " ", usageBasis: "" })),
    ).toEqual({
      source: "Укажите источник.",
      usageBasis: "Укажите основание для использования.",
    });
    expect(draftErrors(draft())).toEqual({});
  });
});

describe("слияние при 409", () => {
  it("правки пользователя остаются, серверное берётся для нетронутого, снятый тег не возвращается", () => {
    const base = draft({
      caption: "A",
      tags: "созвон кот",
      categoryIds: ["c1", "c2"],
    });
    const mine = draft({
      caption: "C",
      tags: "созвон кот пятница",
      categoryIds: ["c1", "c2", "c3"],
    });
    const server = draft({
      caption: "B",
      tags: "созвон",
      categoryIds: ["c2"],
      ownWork: false,
      source: "S",
      usageBasis: "U",
    });
    expect(mergeDraft(base, mine, server)).toEqual({
      categoryIds: ["c2", "c3"],
      caption: "C",
      tags: "созвон пятница",
      ownWork: false,
      source: "S",
      usageBasis: "U",
    });
  });

  it("тег, удалённый пользователем, не возвращается с сервера; добавленный заново — остаётся", () => {
    const base = draft({ tags: "кот созвон" });
    const mine = draft({ tags: "созвон Кот2 кот" });
    const server = draft({ tags: "созвон" });
    expect(
      mergeDraft(base, draft({ tags: "созвон" }), draft({ tags: "кот созвон" }))
        .tags,
    ).toBe("созвон");
    expect(mergeDraft(base, mine, server).tags).toBe("созвон Кот2");
  });
});
