// Время в миллисекундах Unix. На входе только действующие действия на момент снимка.
export interface Post {
  readonly id: string;
  readonly categories: readonly string[];
  readonly visible: boolean;
  readonly authorId: string;
  readonly publishedAt: number;
  readonly actions: readonly {
    kind: "like" | "save";
    userId: string;
    createdAt: number;
  }[];
}

export type Viewer = { id: string; interests: readonly string[] } | null;

export const week = 7 * 24 * 60 * 60 * 1000;

// Веса вычисляются до исключения просмотренных и уже выданных мемов.
export function measureSignals(
  posts: readonly Post[],
  viewer: Viewer,
  now: number,
) {
  const weights = new Map<string, number>();
  for (const category of viewer?.interests ?? []) weights.set(category, 0);
  const votes = new Map<string, number>();
  for (const post of posts) {
    if (!post.visible || votes.has(post.id)) continue;
    const voters = new Set<string>();
    let marked = false;
    for (const { userId, createdAt } of post.actions) {
      if (createdAt > now) continue;
      if (userId === viewer?.id) marked = true;
      if (userId !== post.authorId && createdAt >= now - week)
        voters.add(userId);
    }
    votes.set(post.id, voters.size);
    if (marked) {
      for (const category of new Set(post.categories)) {
        weights.set(category, (weights.get(category) ?? 0) + 1);
      }
    }
  }
  return { weights, votes };
}
