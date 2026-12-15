import { expect, it } from "vitest";
import {
  parseCategoryIds,
  parseTags,
} from "../../src/modules/catalog/catalog.ts";

const id = "00000000-0000-4000-8000-000000000001";

it("accepts unique category UUIDs in lower case", () => {
  expect(parseCategoryIds([id.toUpperCase(), id.replace(/1$/, "2")])).toEqual([
    id,
    id.replace(/1$/, "2"),
  ]);
});

it.each([undefined, [], "id", [42], ["not-a-uuid"], [id, id.toUpperCase()]])(
  "rejects category list %j with 422",
  (value) => {
    expect(() => parseCategoryIds(value)).toThrow(
      expect.objectContaining({ code: "INVALID_DATA", field: "categoryIds" }),
    );
  },
);

it("strips one leading # and outer whitespace, keeps case", () => {
  expect(parseTags([" #КотНаСозвоне ", "созвон", "# мем"])).toEqual([
    "КотНаСозвоне",
    "созвон",
    "мем",
  ]);
});

it("treats missing tags as an empty list", () => {
  expect(parseTags(undefined)).toEqual([]);
});

it.each(["", " ", "#", "##кот", "# #кот", 7, null])(
  "rejects tag %j with 422",
  (tag) => {
    expect(() => parseTags([tag])).toThrow(
      expect.objectContaining({ code: "INVALID_DATA", field: "tags" }),
    );
  },
);

it("rejects tags that are not an array", () => {
  expect(() => parseTags("кот")).toThrow(
    expect.objectContaining({ code: "INVALID_DATA", field: "tags" }),
  );
});
