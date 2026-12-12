import { measureSignals, type Post, type Viewer } from "./signals.ts";

export interface Continuation {
  readonly mode: "general" | "personal";
  readonly position: number;
  readonly pending: readonly string[];
  // Назначенные категории первых четырёх мест, включая повторные места лидеров.
  readonly assigned: readonly string[];
  readonly previous: readonly string[];
}

export interface RankingInput {
  readonly posts: readonly Post[];
  readonly now: number;
  readonly viewer: Viewer;
  readonly viewed: readonly string[];
  readonly issued: readonly string[];
  readonly continuation?: Continuation;
}

function freshestFirst(a: Post, b: Post) {
  return (
    b.publishedAt - a.publishedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  );
}

function discovery(
  pool: Post[],
  weights: Map<string, number>,
  votes: Map<string, number>,
) {
  const outside = pool.filter(
    (post) => !post.categories.some((c) => weights.has(c)),
  );
  const candidates = outside.length ? outside : pool;
  // Уже отсортировано по свежести. Один голос не даёт преимущества.
  let best = candidates[0]!;
  let bestVotes = 1;
  for (const post of candidates) {
    const count = votes.get(post.id) ?? 0;
    if (count > bestVotes) {
      best = post;
      bestVotes = count;
    }
  }
  return best;
}

function personalSlot(
  pool: Post[],
  weights: Map<string, number>,
  pending: string[],
  assigned: string[],
) {
  // Первый в отсортированном пуле — самый свежий кандидат категории.
  const heads = new Map<string, Post>();
  for (const post of pool) {
    for (const c of post.categories) {
      if (weights.has(c) && !heads.has(c)) heads.set(c, post);
    }
  }
  if (!heads.size) return pool[0]!;

  // Сначала завершаем прошлый обход, затем даём место остальным темам блока.
  const next = pending.find((c) => heads.has(c));
  if (next !== undefined) {
    pending.splice(pending.indexOf(next), 1);
    assigned.push(next);
    return heads.get(next)!;
  }
  const seats = (c: string) => assigned.filter((topic) => topic === c).length;
  const [leader, post] = [...heads].sort(
    ([a, x], [b, y]) =>
      weights.get(b)! - weights.get(a)! ||
      seats(a) - seats(b) ||
      freshestFirst(x, y) ||
      (a < b ? -1 : a > b ? 1 : 0),
  )[0]!;
  assigned.push(leader);
  return post;
}

// Выданные ID принадлежат контексту ленты, отдельно от фактических просмотров.
// Для следующей порции вызывающий добавляет ids в issued и передаёт continuation.
export function rankPage(input: RankingInput): {
  ids: string[];
  continuation: Continuation;
} {
  const { weights, votes } = measureSignals(
    input.posts,
    input.viewer,
    input.now,
  );
  const mode = weights.size ? "personal" : "general";
  const prior =
    input.continuation?.mode === mode ? input.continuation : undefined;
  let previous = prior?.previous ?? [];
  let position = prior?.position ?? 0;
  // Уже занятые места принадлежат блоку, даже если интерес временно исчез.
  const assigned = [...(prior?.assigned ?? [])];
  const pending = (prior?.pending ?? []).filter((c) => weights.has(c));
  const known = new Set([...pending, ...assigned]);
  const added = [...weights.keys()].filter((c) => !known.has(c)).sort();
  for (const category of added) pending.push(category);

  const excluded = new Set([...input.viewed, ...input.issued]);
  const unique = new Map(
    input.posts
      .filter((p) => p.visible && !excluded.has(p.id))
      .map((p) => [p.id, p]),
  );
  const pool = [...unique.values()].sort(freshestFirst);
  const ids: string[] = [];
  while (pool.length && ids.length < 10) {
    let chosen: Post;
    if (mode === "general") {
      chosen =
        pool.find((p) => !p.categories.some((c) => previous.includes(c))) ??
        pool[0]!;
    } else if (position === 4) {
      chosen = discovery(pool, weights, votes);
      position = 0;
      // Возвращаем темы в хвост в порядке обхода, по одному разу на блок.
      for (const category of new Set(assigned)) {
        if (weights.has(category)) pending.push(category);
      }
      assigned.length = 0;
    } else {
      chosen = personalSlot(pool, weights, pending, assigned);
      position++;
    }
    ids.push(chosen.id);
    previous = chosen.categories;
    pool.splice(pool.indexOf(chosen), 1);
  }
  return {
    ids,
    continuation: {
      mode,
      position,
      pending,
      assigned,
      previous: previous.toSorted(),
    },
  };
}
