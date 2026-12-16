// Фикстуры жалоб и очереди модератора (MB-207) по схемам ReportInput,
// Receipt, Report, Queue и Decision (docs/openapi.json) до серверных
// маршрутов MB-106. Совпадение со схемами проверяет moderation.test.ts.
import { fixtureCategories, fixtureOwnPost, fixturePost } from "./catalog";
import type {
  FixtureHandler,
  FixtureReply,
  FixtureRequest,
} from "./fixtureTransport";

const reportUrl = (id: string) => `/api/moderation/reports/${id}/image`;
const workId = fixtureCategories.items[0]!.id;

/** Открытые жалобы: нерелевантный тег, чужой материал, удалённый автором мем. */
export const fixtureReports = [
  {
    id: "00000000-0000-4000-8000-0000000000e1",
    postId: fixturePost.id,
    createdAt: "2026-12-11T14:20:00Z",
    reason: "irrelevant_tag",
    note: "Хэштег #созвон сбивает с толку при поиске рабочих мемов.",
    state: "visible",
    caption: "Кот на созвоне",
    tags: ["созвон", "кот"],
    metadata: {
      categoryIds: [workId],
      caption: "Кот на созвоне",
      tags: ["созвон", "кот"],
      ownWork: true,
      source: null,
      usageBasis: null,
    },
    reviewImageUrl: reportUrl("00000000-0000-4000-8000-0000000000e1"),
  },
  {
    id: "00000000-0000-4000-8000-0000000000e2",
    postId: fixtureOwnPost.id,
    createdAt: "2026-12-11T15:05:00Z",
    reason: "rights",
    note: null,
    state: "visible",
    caption: "Ракета на старте",
    tags: [],
    metadata: {
      categoryIds: [workId],
      caption: "Ракета на старте",
      tags: [],
      ownWork: false,
      source: "Архив автора",
      usageBasis: "Разрешение автора",
    },
    reviewImageUrl: reportUrl("00000000-0000-4000-8000-0000000000e2"),
  },
  {
    id: "00000000-0000-4000-8000-0000000000e3",
    postId: "00000000-0000-4000-8000-0000000000a9",
    createdAt: "2026-12-11T15:48:00Z",
    reason: "other",
    note: null,
    state: "deleted",
    caption: null,
    tags: [],
    metadata: { categoryIds: [workId], ownWork: true },
    reviewImageUrl: reportUrl("00000000-0000-4000-8000-0000000000e3"),
  },
];

export type FixtureReport = (typeof fixtureReports)[number];

/** Скрытая модератором публикация: новая жалоба на неё — 404. */
export const fixtureHiddenPostId = "00000000-0000-4000-8000-0000000000a8";

const json = (body: RequestInit["body"]) =>
  JSON.parse(typeof body === "string" ? body : "{}") as Record<string, unknown>;

/**
 * Маршруты жалоб и модерации с общим состоянием. Курсор — позиция следующего
 * обращения ("from-N"), размер страницы 2. role="member" — очередь, файл и
 * решение отвечают 403, как обычному участнику.
 */
export function createModerationFixtures(
  options: { role?: "member" | "moderator"; reports?: FixtureReport[] } = {},
) {
  const moderator = (options.role ?? "moderator") === "moderator";
  let open = [...(options.reports ?? fixtureReports)];
  const decisions = new Map<string, string>();
  const receipts = new Map<string, { data: string; id: string }>();
  const visible = new Set<string>([fixturePost.id, fixtureOwnPost.id]);
  let next = 0;

  function report({ params, body }: FixtureRequest): FixtureReply {
    const { requestKey, reason, note } = json(body);
    const data = JSON.stringify([params.postId, reason, note ?? null]);
    const known = receipts.get(String(requestKey));
    if (known)
      return known.data === data
        ? { status: 201, body: { id: known.id } }
        : { error: 409 };
    if (!visible.has(params.postId!)) return { error: 404 };
    const id = `00000000-0000-4000-8000-00000000f${String(++next).padStart(3, "0")}`;
    receipts.set(String(requestKey), { data, id });
    return { status: 201, body: { id } };
  }

  function queue({ query }: FixtureRequest): FixtureReply {
    if (!moderator) return { error: 403 };
    const cursor = query.get("cursor");
    if (cursor && !/^from-\d+$/.test(cursor)) return { error: 400 };
    const start = cursor ? Number(cursor.slice("from-".length)) : 0;
    const end = start + 2;
    return {
      status: 200,
      body: {
        items: open.slice(start, end),
        nextCursor: end < open.length ? `from-${end}` : null,
      },
    };
  }

  function image({ params }: FixtureRequest): FixtureReply {
    if (!moderator) return { error: 403 };
    const found = open.find((r) => r.id === params.reportId);
    // Байтов изображения в фикстурах нет: 200 без тела.
    return found && found.state !== "deleted"
      ? { status: 200 }
      : { error: 404 };
  }

  function decide({ params, body }: FixtureRequest): FixtureReply {
    if (!moderator) return { error: 403 };
    const id = params.reportId!;
    const decision = json(body);
    const data = JSON.stringify(decision);
    const earlier = decisions.get(id);
    if (earlier) return earlier === data ? { status: 204 } : { error: 409 };
    const found = open.find((r) => r.id === id);
    if (!found) return { error: 404 };
    const { action, tag } = decision;
    if (
      action === "remove_tag" &&
      !(found.tags as string[]).includes(String(tag))
    )
      return { error: 409 };
    if (action === "hide" && found.state === "deleted") return { error: 409 };
    if (action === "hide") visible.delete(found.postId);
    decisions.set(id, data);
    open = open.filter((r) => r.id !== id);
    return { status: 204 };
  }

  /** Другой модератор уже принял решение по обращению. */
  function decideElsewhere(id: string, decision: object) {
    decisions.set(id, JSON.stringify(decision));
    open = open.filter((r) => r.id !== id);
  }

  const handlers: Record<string, FixtureHandler> = {
    "POST /posts/:postId/reports": report,
    "GET /moderation/reports": queue,
    "GET /moderation/reports/:reportId/image": image,
    "PUT /moderation/reports/:reportId/decision": decide,
  };
  return { handlers, decideElsewhere };
}
