import { ReportPost } from "../moderation/ReportPost";
import type { Post } from "../posts/post";
import { PostActions } from "./PostActions";

/** Кнопки карточки (слот actions у ui/PostCard): тот же код, что на странице мема. */
export function CardActions({ post }: { post: Post }) {
  return (
    <>
      <PostActions post={post} compact />
      {/* Свой мем — без жалобы, как на странице мема (ADR-015). */}
      {!post.owner && <ReportPost postId={post.id} compact />}
    </>
  );
}
