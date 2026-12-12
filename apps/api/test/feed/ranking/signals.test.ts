import { expect, it } from "vitest";
import {
  measureSignals,
  type Post,
} from "../../../src/modules/feed/ranking/signals.ts";

const day = 86400000;
const now = day * 10;
const old = now - 7 * day - 1;
const post: Post = {
  id: "1",
  categories: ["A", "B"],
  visible: true,
  authorId: "me",
  publishedAt: 0,
  actions: [],
};
const like = { userId: "me", createdAt: now, kind: "like" } as const;
const save = { userId: "me", createdAt: old, kind: "save" } as const;

it("counts a marked post once per category until the last action is removed", () => {
  for (const actions of [[like, save], [save], [like], []]) {
    const { weights, votes } = measureSignals(
      [{ ...post, actions }],
      { id: "me", interests: ["A"] },
      now,
    );
    expect(Object.fromEntries(weights)).toEqual(
      actions.length ? { A: 1, B: 1 } : { A: 0 },
    );
    expect(votes.get("1")).toBe(0);
  }
});

it("counts distinct non-authors per post over the last seven days only", () => {
  const actions = [
    like,
    save,
    { ...like, userId: "x", createdAt: now - 7 * day },
    { ...like, userId: "y" },
    { ...save, userId: "y", createdAt: now },
    { ...like, userId: "future", createdAt: now + 1 },
  ];
  const posts = [
    { ...post, authorId: "z", actions },
    { ...post, id: "2", authorId: "x", actions: [save] },
  ];
  const result = measureSignals(posts, { id: "me", interests: [] }, now);
  expect(result.votes).toEqual(
    new Map([
      ["1", 3],
      ["2", 0],
    ]),
  );
  expect(result.weights.get("A")).toBe(2);
  expect(
    measureSignals(
      [{ ...posts[0]!, actions: actions.slice(1) }],
      null,
      now,
    ).votes.get("1"),
  ).toBe(2);
});

it("ignores hidden and deleted posts and never personalizes a guest", () => {
  const marked = { ...post, actions: [like] };
  expect(
    measureSignals(
      [{ ...marked, visible: false }],
      { id: "me", interests: [] },
      now,
    ).weights.size,
  ).toBe(0);
  expect(measureSignals([marked], null, now).weights.size).toBe(0);
});
