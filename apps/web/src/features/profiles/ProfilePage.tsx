import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { useApiClient } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError } from "../../api/errors";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import { PageHeading } from "../../ui/PageHeading/PageHeading";
import { PostResults, usePostPages } from "../search/PostResults";
import styles from "../search/search.module.css";

/** Публичный профиль по OpenAPI (Profile): только id и nickname. */
interface Profile {
  id: string;
  nickname: string;
}

/**
 * Публичный профиль /profiles/:userId (profile() прототипа): ник и
 * публикации автора по курсору. Неизвестный или скрытый (404, неверный ID —
 * 400) — «Профиль недоступен» без данных. Ссылки на свои коллекции — MB-208.
 */
export function ProfilePage() {
  const { userId = "" } = useParams();
  const api = useApiClient();
  const path = apiPath`/profiles/${userId}`;
  const profile = useQuery({
    queryKey: apiKey(path),
    queryFn: ({ signal }) => api.get<Profile>(path, { signal }),
  });
  const { pages, restart } = usePostPages(
    apiPath`/profiles/${userId}/posts`,
    {},
    profile.isSuccess,
  );

  let content;
  if (profile.isPending) content = <p>Загружаем профиль…</p>;
  else if (profile.isError)
    content =
      profile.error instanceof ApiError &&
      (profile.error.status === 404 || profile.error.status === 400) ? (
        <div className={styles.state}>
          <p>Профиль недоступен</p>
          <Link to="/">Перейти в ленту</Link>
        </div>
      ) : (
        <div className={styles.state} aria-busy={profile.isFetching}>
          <p>Не удалось загрузить профиль</p>
          {profile.isFetching && <p>Загружаем профиль…</p>}
          <Button
            variant="secondary"
            disabled={profile.isFetching}
            onClick={() => void profile.refetch()}
          >
            Повторить
          </Button>
        </div>
      );
  else
    content = (
      <>
        <h2 className={styles.nickname}>@{profile.data.nickname}</h2>
        <PostResults
          pages={pages}
          restart={restart}
          label="Публикации"
          empty="Здесь пока нет публикаций."
          error="Не удалось загрузить публикации"
        />
      </>
    );

  return (
    <>
      <PageHeading title="Профиль автора" />
      {content}
    </>
  );
}
