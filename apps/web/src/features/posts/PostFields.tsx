import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { useApiClient } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import { Chip } from "../../ui/Chip/Chip";
import { Field } from "../accounts/Field";
import type { Draft } from "./post";
import accounts from "../accounts/accounts.module.css";
import styles from "./posts.module.css";

interface Categories {
  items: { id: string; name: string }[];
}

interface PostFieldsProps {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
  errors: Record<string, string>;
}

/**
 * Поля метаданных для создания и правки: категории из GET /categories,
 * подпись (без лимита, ADR-011), хэштеги одним полем, чья это работа;
 * у чужой — источник и основание.
 */
export function PostFields({ draft, onChange, errors }: PostFieldsProps) {
  const api = useApiClient();
  const id = useId();
  const categories = useQuery({
    queryKey: apiKey(apiPath`/categories`),
    queryFn: ({ signal }) =>
      api.get<Categories>(apiPath`/categories`, { signal }),
  });
  const toggle = (categoryId: string) =>
    onChange({
      categoryIds: draft.categoryIds.includes(categoryId)
        ? draft.categoryIds.filter((x) => x !== categoryId)
        : [...draft.categoryIds, categoryId],
    });
  const error = (name: string) =>
    errors[name] && (
      <p id={`${id}-${name}`} className={accounts.error}>
        {errors[name]}
      </p>
    );
  const describedBy = (name: string) =>
    errors[name] ? `${id}-${name}` : undefined;

  return (
    <>
      <div className={accounts.field}>
        <span id={`${id}-categories`}>Категории</span>
        {categories.isPending ? (
          <p>Загружаем категории…</p>
        ) : categories.isError ? (
          <div className={accounts.actions}>
            <p>Не удалось загрузить категории.</p>
            <Button
              variant="secondary"
              onClick={() => void categories.refetch()}
            >
              Повторить
            </Button>
          </div>
        ) : (
          <div
            role="group"
            aria-labelledby={`${id}-categories`}
            aria-describedby={describedBy("categoryIds")}
            data-invalid={errors.categoryIds ? "" : undefined}
            className={accounts.actions}
          >
            {categories.data.items.map((category) => (
              <Chip
                key={category.id}
                pressed={draft.categoryIds.includes(category.id)}
                onClick={() => toggle(category.id)}
              >
                {category.name}
              </Chip>
            ))}
          </div>
        )}
        {error("categoryIds")}
      </div>
      <Field
        label="Подпись"
        name="caption"
        value={draft.caption}
        onChange={(event) => onChange({ caption: event.target.value })}
        error={errors.caption}
      />
      <Field
        label="Хэштеги"
        name="tags"
        hint="Через пробел или запятую, например: созвон, пятница."
        value={draft.tags}
        onChange={(event) => onChange({ tags: event.target.value })}
        error={errors.tags}
      />
      <fieldset
        className={styles.fieldset}
        aria-describedby={describedBy("ownWork")}
      >
        <legend>Чья это работа?</legend>
        {[
          [true, "Моя работа"],
          [false, "Чужая работа"],
        ].map(([value, label]) => (
          <label key={String(value)} className={styles.radio}>
            <input
              type="radio"
              name={`${id}-own`}
              checked={draft.ownWork === value}
              onChange={() => onChange({ ownWork: value as boolean })}
              aria-invalid={errors.ownWork ? true : undefined}
            />
            {label}
          </label>
        ))}
        {error("ownWork")}
      </fieldset>
      {draft.ownWork === false && (
        <>
          <Field
            label="Источник"
            name="source"
            hint="Где опубликован оригинал или кто автор."
            value={draft.source}
            onChange={(event) => onChange({ source: event.target.value })}
            error={errors.source}
          />
          <Field
            label="Основание для использования"
            name="usageBasis"
            hint="Например: разрешение автора или свободная лицензия."
            value={draft.usageBasis}
            onChange={(event) => onChange({ usageBasis: event.target.value })}
            error={errors.usageBasis}
          />
        </>
      )}
    </>
  );
}
