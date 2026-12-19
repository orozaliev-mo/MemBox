import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { useApiClient } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError } from "../../api/errors";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import { PageHeading } from "../../ui/PageHeading/PageHeading";
import { Field } from "../accounts/Field";
import { PostActions } from "../library/PostActions";
import { CreatePost } from "./CreatePost";
import { ReportPost } from "../moderation/ReportPost";
import { DeletePost } from "./DeletePost";
import { EditPost } from "./EditPost";
import { PostDialog } from "./PostDialog";
import type { Post } from "./post";
import accounts from "../accounts/accounts.module.css";
import styles from "./posts.module.css";

const dateFormat = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long" });

/**
 * Страница мема /posts/:postId (detail() прототипа). Скрытая, удалённая или
 * неизвестная публикация (404, неверный ID — 400): «Публикация недоступна»
 * и ссылка в ленту, без изображения и подробностей.
 */
export function PostPage() {
  const { postId = "" } = useParams();
  const api = useApiClient();
  const path = apiPath`/posts/${postId}`;
  const post = useQuery({
    queryKey: apiKey(path),
    queryFn: ({ signal }) => api.get<Post>(path, { signal }),
  });

  let content;
  if (post.isPending) content = <p>Загружаем публикацию…</p>;
  else if (post.isError)
    content =
      post.error instanceof ApiError &&
      (post.error.status === 404 || post.error.status === 400) ? (
        <div className={accounts.form}>
          <p className={styles.unavailable}>Публикация недоступна</p>
          <Link className={accounts.link} to="/">
            Перейти в ленту
          </Link>
        </div>
      ) : (
        <div className={accounts.actions}>
          <p role="alert">Не удалось загрузить публикацию.</p>
          <Button variant="secondary" onClick={() => void post.refetch()}>
            Повторить
          </Button>
        </div>
      );
  // Состояние страницы (жалоба, сообщения, диалоги) — своё у каждого мема (ревью N1).
  else content = <PostView key={post.data.id} post={post.data} />;

  return (
    <>
      <PageHeading title="Просмотр мема">
        <CreatePost />
      </PageHeading>
      {content}
    </>
  );
}

function PostView({ post }: { post: Post }) {
  const [notice, setNotice] = useState("");
  const [shareUrl, setShareUrl] = useState("");
  const { owner } = post;

  /**
   * Смартфон с системным меню — navigator.share (отмена молча оставляет на
   * странице), иначе буфер обмена; при ошибке — адрес для ручного копирования.
   */
  async function share() {
    const url = new URL(post.sharePath, window.location.origin).href;
    setNotice("");
    try {
      if (window.matchMedia?.("(max-width: 720px)").matches && navigator.share)
        return await navigator.share({ url });
      await navigator.clipboard.writeText(url);
      setNotice("Ссылка скопирована");
    } catch (error) {
      if ((error as Error | null)?.name === "AbortError") return;
      setShareUrl(url);
    }
  }

  return (
    <article className={styles.detail}>
      <div className={styles.canvas}>
        <img
          className={styles.image}
          src={post.image.url}
          width={post.image.width}
          height={post.image.height}
          alt={post.caption ?? "Изображение публикации"}
        />
      </div>
      <div className={styles.details}>
        <Link className={styles.byline} to={`/profiles/${post.author.id}`}>
          @{post.author.nickname}
        </Link>
        {post.caption && <h2 className={styles.caption}>{post.caption}</h2>}
        <ul className={styles.chips} aria-label="Категории">
          {post.categories.map((category) => (
            <li key={category.id}>
              <Link
                to={`/search?categoryId=${encodeURIComponent(category.id)}`}
              >
                {category.name}
              </Link>
            </li>
          ))}
        </ul>
        {post.tags.length > 0 && (
          <ul className={styles.chips} aria-label="Хэштеги">
            {post.tags.map((tag) => (
              // Точный тег (MB-206): # кодируется как %23.
              <li key={tag}>
                <Link to={`/search?q=${encodeURIComponent(`#${tag}`)}`}>
                  #{tag}
                </Link>
              </li>
            ))}
          </ul>
        )}
        <time className={styles.date} dateTime={post.publishedAt}>
          {dateFormat.format(new Date(post.publishedAt))}
        </time>
        {owner && (
          // Только автору (ADR-011): в публичном Post этих полей нет.
          <dl className={styles.owner}>
            <dt>Работа</dt>
            <dd>{owner.metadata.ownWork ? "Моя работа" : "Чужая работа"}</dd>
            {!owner.metadata.ownWork && (
              <>
                <dt>Источник</dt>
                <dd>{owner.metadata.source}</dd>
                <dt>Основание</dt>
                <dd>{owner.metadata.usageBasis}</dd>
              </>
            )}
          </dl>
        )}
        <PostActions post={post} />
        <div className={styles.actions}>
          <Button variant="secondary" onClick={() => void share()}>
            Поделиться ссылкой
          </Button>
          {!owner && <ReportPost postId={post.id} />}
          {owner && (
            <>
              <EditPost post={{ ...post, owner }} onSaved={setNotice} />
              <DeletePost postId={post.id} />
            </>
          )}
        </div>
        <p className={styles.notice} aria-live="polite">
          {notice}
        </p>
      </div>
      <PostDialog
        open={!!shareUrl}
        title="Ссылка на мем"
        onClose={() => setShareUrl("")}
      >
        <Field
          label="Скопируйте адрес"
          readOnly
          value={shareUrl}
          onFocus={(event) => event.currentTarget.select()}
        />
      </PostDialog>
    </article>
  );
}
