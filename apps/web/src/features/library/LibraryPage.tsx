import { useId, type ReactNode } from "react";
import { Link } from "react-router";
import { useSession } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { Button } from "../../ui/Button/Button";
import { PageHeading } from "../../ui/PageHeading/PageHeading";
import { accountPaths, type AccountState } from "../accounts/intent";
import type { Post } from "../posts/post";
import { CreateCollection } from "./CreateCollection";
import { COLLECTIONS, plural, usePages, type Collection } from "./library";
import accounts from "../accounts/accounts.module.css";
import styles from "./library.module.css";

/**
 * /collections: коллекции и «Сохранённое» владельца. Гость видит
 * приглашение войти с возвратом; запросы /me уходят только у участника.
 */
export function LibraryPage() {
  const session = useSession();
  const member = session.status === "ready" && session.session.authenticated;
  return (
    <>
      <PageHeading title="Коллекции" />
      {session.status === "ready" && !member && (
        <SignInInvite from="/collections" />
      )}
      {member && <Library />}
    </>
  );
}

/** Гостю: приглашение войти с возвратом на эту страницу; запросов /me нет. */
export function SignInInvite({ from }: { from: string }) {
  return (
    <p>
      Сохранённые мемы и коллекции видны только вам.{" "}
      <Link
        className={accounts.link}
        to={accountPaths.login}
        state={{ from } satisfies AccountState}
      >
        Войти
      </Link>
    </p>
  );
}

function Library() {
  const saved = usePages<Post>(apiPath`/me/saved`);
  return (
    <>
      <p className={accounts.note}>Только для вас</p>
      <Section title="Мои коллекции">
        <CreateCollection />
        <Collections />
      </Section>
      <Section title="Сохранённое">
        <PostList
          query={saved}
          empty="Сохранённых мемов пока нет."
          error="Не удалось загрузить сохранённое."
        />
      </Section>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className={styles.section} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

function Collections() {
  const query = usePages<Collection>(COLLECTIONS);
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Paged
      query={query}
      count={items.length}
      empty="Коллекций пока нет."
      error="Не удалось загрузить коллекции."
    >
      <ul className={styles.albums}>
        {items.map((c) => (
          <li key={c.id}>
            <Link className={styles.album} to={`/collections/${c.id}`}>
              <span className={styles.covers}>
                {c.covers.map((cover) => (
                  <img key={cover.url} src={cover.url} alt="" />
                ))}
              </span>
              <strong>{c.name}</strong>
              <small>{plural(c.visibleCount)}</small>
            </Link>
          </li>
        ))}
      </ul>
    </Paged>
  );
}

type Query = ReturnType<typeof usePages<unknown>>;

/** Список мемов /me (Posts): «Сохранённое» и состав коллекции. */
export function PostList({
  query,
  empty,
  error,
}: {
  query: ReturnType<typeof usePages<Post>>;
  empty: string;
  error: string;
}) {
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Paged query={query} count={items.length} empty={empty} error={error}>
      <ul className={styles.grid}>
        {items.map((post) => (
          <li key={post.id}>
            <Link to={`/posts/${post.id}`}>
              <img
                src={post.image.url}
                width={post.image.width}
                height={post.image.height}
                alt={post.caption ?? "Мем без подписи"}
              />
            </Link>
          </li>
        ))}
      </ul>
    </Paged>
  );
}

/** Загрузка, ошибка с «Повторить», пусто и «Показать ещё» по nextCursor. */
function Paged({
  query,
  count,
  empty,
  error,
  children,
}: {
  query: Query;
  count: number;
  empty: string;
  error: string;
  children: ReactNode;
}) {
  if (query.isPending) return <p role="status">Загружаем…</p>;
  const failed = query.isError;
  return (
    <>
      {count > 0 && children}
      {!failed && !count && <p>{empty}</p>}
      {failed && <p role="alert">{error}</p>}
      {(failed || query.hasNextPage) && (
        <Button
          variant="secondary"
          disabled={query.isFetching}
          onClick={() => void (count ? query.fetchNextPage() : query.refetch())}
        >
          {failed ? "Повторить" : "Показать ещё"}
        </Button>
      )}
    </>
  );
}
