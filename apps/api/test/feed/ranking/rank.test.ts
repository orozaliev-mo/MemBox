import { expect, it } from "vitest";
import {
  rankPage,
  type RankingInput,
} from "../../../src/modules/feed/ranking/rank.ts";
import type { Post } from "../../../src/modules/feed/ranking/signals.ts";

const now = 100;
const viewer = (topics: string) => ({ id: "me", interests: [...topics] });
// Строки от свежих к старым. Например, AB1 относится к A и B.
function catalog(ids: string, votes: Record<string, number> = {}): Post[] {
  return ids.split(" ").map((id, index) => ({
    id,
    categories: [...id.replace(/\d/g, "")],
    publishedAt: now - index,
    visible: true,
    authorId: "author",
    actions: Array.from({ length: votes[id] ?? 0 }, (_, i) => ({
      kind: "like",
      createdAt: now,
      userId: String(i),
    })),
  }));
}
function page(posts: Post[], topics = "", options: Partial<RankingInput> = {}) {
  return rankPage({
    posts,
    now,
    viewer: viewer(topics),
    viewed: [],
    issued: [],
    ...options,
  });
}
it("alternates disjoint categories across pages and falls back to newest", () => {
  const posts = catalog("AB1 A2 B1 C1 A3");
  const first = page(posts.slice(0, 1), "", { viewer: null });
  expect(
    page(posts, "", {
      issued: first.ids,
      continuation: first.continuation,
      viewer: null,
    }).ids,
  ).toEqual(["C1", "A2", "B1", "A3"]);
  expect(page(catalog("A1 A2 B1 A3")).ids).toEqual(["A1", "B1", "A2", "A3"]);
});

it("separates history and issued ids, excludes invisible posts and deduplicates", () => {
  const posts = catalog("A1 A2 B1 C1 D1");
  expect(
    page(
      [
        ...posts,
        ...posts,
        { ...posts[0]!, id: "hidden", visible: false, publishedAt: 200 },
      ],
      "",
      { viewed: ["A1"], issued: ["A2"] },
    ).ids,
  ).toEqual(["B1", "C1", "D1"]);
  expect(page(posts, "", { viewed: ["A1"] }).ids).toContain("A2");
});

it.each([
  ["A A A A A B", "A1 B1 A2 A3"],
  ["A B", "A1 B1 B2 A2"],
  ["A B C", "A1 B1 C1 B2"],
])("allocates four slots for signals %s", (signals, expected) => {
  const marked = signals.split(" ").map((topic, i) => ({
    ...catalog(topic)[0]!,
    id: String(i),
    actions: [{ kind: "save" as const, userId: "me", createdAt: now }],
  }));
  const result = page([...catalog("A1 B1 C1 B2 B3 A2 A3 C2"), ...marked], "", {
    viewed: marked.map((p) => p.id),
  });
  expect(result.ids.slice(0, 4).sort()).toEqual(expected.split(" ").sort());
});

it.each([
  [{ AB1: 10, C1: 1 }, "C1"],
  [{ D1: 2, C1: 1 }, "D1"],
  [{ D1: 2, C1: 2 }, "C1"],
  [{ D1: 1 }, "C1"],
  [{ D1: 3, C1: 2 }, "D1"],
] as const)(
  "selects outside interests before comparing votes %j",
  (votes, expected) => {
    expect(page(catalog("C1 A1 A2 D1 A3 A4 AB1", votes), "A").ids[4]).toBe(
      expected,
    );
  },
);
it("uses remaining interests when all topics are selected", () => {
  expect(page(catalog("A1 A2 A3 A4 A5 A6", { A6: 2 }), "A").ids[4]).toBe("A6");
});
it("assigns a multi-topic post once and fills exhausted interests by freshness", () => {
  expect(page(catalog("X1 AB1 B1 X2 X3 X4", { X4: 3 }), "AB").ids).toEqual([
    "AB1",
    "B1",
    "X1",
    "X2",
    "X4",
    "X3",
  ]);
});
it("rotates five topics beyond the first block and beyond the tenth card", () => {
  const posts = catalog(
    "A1 B1 C1 D1 E1 A2 B2 C2 D2 E2 A3 B3 C3 D3 E3 X1 X2 X3",
  );
  const first = page(posts, "ABCDE");
  expect(first.ids).toEqual([
    "A1",
    "B1",
    "C1",
    "D1",
    "X1",
    "E1",
    "A2",
    "B2",
    "C2",
    "X2",
  ]);
  expect(
    page(posts, "ABCDE", {
      issued: first.ids,
      continuation: first.continuation,
    }).ids.slice(0, 5),
  ).toEqual(["D2", "E2", "A3", "B3", "X3"]);
});
it("continues a partial block through an empty page and a change of interests", () => {
  const first = page(catalog("A1 B1"), "AB");
  const empty = page([], "AC", { continuation: first.continuation });
  const next = page(catalog("X1 A2 C1 X2 A3 X3", { X3: 2 }), "AC", {
    continuation: empty.continuation,
  });
  expect(next.ids.slice(0, 3)).toEqual(["C1", "A2", "X3"]);
});
it("keeps both allocated seats through AB → B → AB and finishes 2+2", () => {
  const first = page(catalog("A1 B1"), "AB");
  const empty = page([], "B", { continuation: first.continuation });
  expect(empty.ids).toEqual([]);
  const rest = page(catalog("A2 A3 B2 B3 X1"), "AB", {
    continuation: empty.continuation,
  });
  expect([...first.ids, ...rest.ids.slice(0, 3)]).toEqual([
    "A1",
    "B1",
    "A2",
    "B2",
    "X1",
  ]);
  expect(empty.continuation.assigned).toEqual(["A", "B"]);
});

it("only requeues interests still active after discovery", () => {
  const first = page(catalog("A1 B1 A2 B2"), "AB");
  const next = page(catalog("X1"), "B", { continuation: first.continuation });
  expect(next.continuation.pending).toEqual(["B"]);
  expect(next.continuation.assigned).toEqual([]);
});

it("assigns a shared candidate to the same equal leader under category permutations", () => {
  const posts = catalog("A1 B1 AB1 A2 B2");
  const reversed = posts.map((p) => ({
    ...p,
    categories: p.categories.toReversed(),
  }));
  const expected = page(posts, "AB");
  expect(expected.ids.slice(0, 4)).toEqual(["A1", "B1", "AB1", "B2"]);
  expect(page(reversed, "AB")).toEqual(expected);
});

it.each(["", "AB"])("normalizes previous categories for '%s'", (topics) => {
  const result = page(catalog("BA1"), topics);
  expect(result.continuation.previous).toEqual(["A", "B"]);
});

function liked(id: string): Post {
  return {
    ...catalog(id)[0]!,
    actions: [{ kind: "like", userId: "me", createdAt: now }],
  };
}

it("uses the new leader for both remaining personal seats", () => {
  const first = page([...catalog("A1 B1"), liked("A0")], "AB", {
    viewed: ["A0"],
  });
  expect(first.continuation.assigned).toEqual(["A", "B"]);
  const next = page([...catalog("A2 B2 B3"), liked("B0")], "AB", {
    viewed: ["B0"],
    continuation: first.continuation,
  });
  expect(next.ids.slice(0, 2)).toEqual(["B2", "B3"]);
});

it("gives a newly added interest a seat before repeating a leader", () => {
  const first = page(catalog("A1 B1"), "AB");
  const next = page(catalog("A2 B2 C1"), "ABC", {
    continuation: first.continuation,
  });
  expect(next.ids[0]).toBe("C1");
});

it("serves a replenished category skipped for lack of candidates", () => {
  const first = page(catalog("A1 A2"), "AB");
  expect(first.continuation.pending).toEqual(["B"]);
  const next = page(catalog("A3 B1"), "AB", {
    continuation: first.continuation,
  });
  expect(next.ids).toEqual(["B1", "A3"]);
});

it("updates reaction-derived interests across consecutive empty pages", () => {
  const first = page([liked("A1"), liked("B1")]);
  let continuation = first.continuation;
  for (const id of ["B1", "A1", "B1"]) {
    const empty = page([liked(id)], "", { issued: first.ids, continuation });
    expect(empty.ids).toEqual([]);
    expect(empty.continuation.position).toBe(2);
    expect(empty.continuation.assigned).toEqual(["A", "B"]);
    continuation = empty.continuation;
  }
  const next = page([liked("B1"), ...catalog("A2 B2 B3")], "", {
    issued: first.ids,
    continuation,
  });
  expect(next.ids.slice(0, 2)).toEqual(["B2", "B3"]);
});

it("restarts on mode change and incorporates new history", () => {
  const first = page(catalog("A1 A2 A3 A4"), "A");
  const general = page(catalog("A5 A6 B1"), "", {
    continuation: first.continuation,
    viewed: ["A5"],
  });
  expect(general.ids).toEqual(["A6", "B1"]);
  expect(
    page(catalog("A7 B2"), "B", { continuation: general.continuation }).ids,
  ).toEqual(["B2", "A7"]);
});
it.each(["", "A", "AB", "ABCDE", "ABCDEFG"])(
  "matches continuous order at every cut for '%s'",
  (topics) => {
    const posts = catalog("A1 B1 C1 D1 E1 F1 G1 X1 B2 A2 X2 C2 F2 G2 D2 E2");
    const full = page(posts, topics);
    for (let cut = 0; cut < 10; cut++) {
      const prefix = full.ids.slice(0, cut);
      const first = page(
        posts.filter((p) => prefix.includes(p.id)),
        topics,
      );
      expect(first.ids).toEqual(prefix);
      const rest = page(posts, topics, {
        issued: first.ids,
        continuation: structuredClone(first.continuation),
      });
      expect(rest.ids.slice(0, 10 - cut)).toEqual(full.ids.slice(cut));
    }
  },
);

it("retains the round-robin order for six full pages", () => {
  const topics = "ABCDEFG";
  const posts = catalog(
    Array.from({ length: 12 }, (_, i) =>
      [...(topics + "X")].map((c) => c + i).join(" "),
    ).join(" "),
  );
  const issued: string[] = [];
  let continuation: RankingInput["continuation"];
  for (let i = 0; i < 6; i++) {
    const result = page(posts, topics, { issued, continuation });
    issued.push(...result.ids);
    continuation = result.continuation;
  }
  expect(new Set(issued).size).toBe(60);
  expect(
    issued
      .filter((_, i) => i % 5 !== 4)
      .map((id) => id[0])
      .join(""),
  ).toBe(topics.repeat(7).slice(0, 48));
  expect(issued.filter((_, i) => i % 5 === 4)).toEqual(
    Array.from({ length: 12 }, (_, i) => "X" + i),
  );
});

it("recomputes signals on issued posts and drops them after cancellation", () => {
  const posts = catalog("A1 B1 B2 A2");
  const first = page(posts.slice(0, 1));
  const marked = {
    ...posts[0]!,
    actions: [{ kind: "like" as const, userId: "me", createdAt: now }],
  };
  const next = page([marked, posts[3]!], "", {
    issued: first.ids,
    continuation: first.continuation,
  });
  expect(next.continuation.mode).toBe("personal");
  expect(next.ids).toEqual(["A2"]);
  const last = page(posts, "", {
    issued: [...first.ids, ...next.ids],
    continuation: next.continuation,
  });
  expect(last.continuation.mode).toBe("general");
  expect(last.ids).toEqual(["B1", "B2"]);
});

it("breaks equal timestamps by stable ID regardless of input order", () => {
  const posts = catalog("A1 B1 A2 B2 X1 X2", { X1: 2, X2: 2 }).map((p) => ({
    ...p,
    publishedAt: 1,
  }));
  expect(page(posts, "AB")).toEqual(page(posts.toReversed(), "AB"));
});

it("returns at most ten, then two, then only new items without mutating input", () => {
  const posts = catalog("A1 A2 B1 C1 B2 C2 A3 B3 C3 A4 B4 C4");
  const snapshot = structuredClone(posts);
  const first = page(posts, "AB");
  expect(first.ids).toHaveLength(10);
  const options = { issued: first.ids, continuation: first.continuation };
  const copy = structuredClone(options);
  const second = page(posts, "AB", options);
  expect(second.ids).toHaveLength(2);
  expect(page(posts, "AB", options)).toEqual(second);
  expect(options).toEqual(copy);
  expect(posts).toEqual(snapshot);
  const end = {
    issued: [...first.ids, ...second.ids],
    continuation: second.continuation,
  };
  expect(page(posts, "AB", end).ids).toEqual([]);
  expect(page([...posts, ...catalog("D1")], "AB", end).ids).toEqual(["D1"]);
});
