import { useQuery } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { useApiClient } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError } from "../../api/errors";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import { PageHeading } from "../../ui/PageHeading/PageHeading";
import { CreatePost } from "../posts/CreatePost";
import { PostResults, usePostPages } from "./PostResults";
// Ряд категорий — стили ленты (MB-205), без копии.
import feed from "../feed/feed.module.css";
import styles from "./search.module.css";

interface Categories {
  items: { id: string; name: string }[];
}

/**
 * Поиск (SPEC discovery, API.md). Критерий хранится в адресе: ?q= или
 * ?categoryId=, взаимоисключающие (выбор одного очищает другой); в API уходит
 * ровно один. Текст отправляется формой, внешние пробелы обрезаются; пустой
 * запрос — подсказка без обращения к API. Ведущий # кодируется в адресе и
 * запросе как %23. ?categoryId= открывается и из ряда категорий ленты.
 */
export function SearchPage() {
  const api = useApiClient();
  const [params, setParams] = useSearchParams();
  const q = params.get("q")?.trim() ?? "";
  const categoryId = q ? "" : (params.get("categoryId") ?? "");
  const criterion = q ? { q } : categoryId ? { categoryId } : {};
  const { pages, restart } = usePostPages(
    apiPath`/search`,
    criterion,
    !!(q || categoryId),
  );

  const categories = useQuery({
    queryKey: apiKey(apiPath`/categories`),
    queryFn: ({ signal }) =>
      api.get<Categories>(apiPath`/categories`, { signal }),
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = String(new FormData(event.currentTarget).get("q")).trim();
    // Новый поиск — текущие данные с первой страницы, даже с тем же текстом
    // (SPEC discovery); «Назад» и «Вперёд» сброса не делают.
    if (text) restart({ q: text });
    setParams(text ? { q: text } : {});
  };

  return (
    <>
      <PageHeading title="Поиск">
        <CreatePost />
      </PageHeading>
      <form role="search" className={styles.form} onSubmit={submit}>
        {/* key: поле показывает критерий из адреса, после «Назад» и выбора
            категории (неотправленный текст очищается). */}
        <input
          key={params.toString()}
          type="search"
          name="q"
          defaultValue={q}
          className={styles.input}
          placeholder="Подпись, категория или #хэштег"
          aria-label="Поиск по подписи, категории или хэштегу"
        />
        <Button type="submit">Найти</Button>
      </form>
      {categories.data && (
        <ul
          className={`${feed.topics} ${styles.categories}`}
          aria-label="Категории"
        >
          {categories.data.items.map((category) => (
            <li key={category.id}>
              <Link
                className={feed.topic}
                to={`?categoryId=${encodeURIComponent(category.id)}`}
                aria-current={category.id === categoryId ? "true" : undefined}
                onClick={() => restart({ categoryId: category.id })}
              >
                {category.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {q || categoryId ? (
        <PostResults
          pages={pages}
          restart={restart}
          label="Результаты"
          empty="Совпадений нет. Попробуйте другую подпись, категорию или хэштег."
          error={
            !(pages.error instanceof ApiError && pages.error.status === 400) ? (
              "Не удалось выполнить поиск"
            ) : q ? (
              "Запрос не удалось разобрать. Измените текст поиска."
            ) : (
              <>
                Категория не найдена. <Link to="?">Сбросить выбор</Link>
              </>
            )
          }
        />
      ) : (
        <p className={styles.state}>Введите текст или выберите категорию</p>
      )}
    </>
  );
}
