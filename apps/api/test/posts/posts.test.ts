import { expect, it } from "vitest";
import { parseMetadata } from "../../src/modules/posts/posts.ts";

const categoryIds = ["00000000-0000-4000-8000-000000000001"];

it("fills omitted fields for a full replacement", () => {
  expect(parseMetadata({ categoryIds, ownWork: true, caption: "  " })).toEqual({
    caption: null,
    categoryIds,
    tags: [],
    ownWork: true,
    source: null,
    usageBasis: null,
  });
});

it.each([
  [null, "metadata"],
  [[], "metadata"],
  [{ categoryIds, ownWork: true, author: "x" }, "metadata"],
  [{ categoryIds, ownWork: "yes" }, "ownWork"],
  [{ categoryIds, ownWork: true, caption: 1 }, "caption"],
  [{ categoryIds, ownWork: false, usageBasis: "Да" }, "source"],
  [
    { categoryIds, ownWork: false, source: "Архив", usageBasis: " " },
    "usageBasis",
  ],
  [{ categoryIds: [], ownWork: true }, "categoryIds"],
  [{ categoryIds, ownWork: true, tags: ["##"] }, "tags"],
])("rejects %j with 422 on %s", (value, field) => {
  expect(() => parseMetadata(value)).toThrow(
    expect.objectContaining({ code: "INVALID_DATA", field }),
  );
});
