import { useId, type CSSProperties, type ReactNode, type Ref } from "react";
import { Link } from "react-router";
import styles from "./PostCard.module.css";

/** Высота строки автора и кнопок; совпадает с .info в PostCard.module.css. */
export const POST_CARD_INFO = 44;

/** Поля Post, которые показывает карточка. */
interface CardPost {
  id: string;
  caption: string | null;
  image: { url: string; width: number; height: number };
  author: { id: string; nickname: string };
}

/**
 * Карточка мема для ленты, поиска, профиля и библиотеки (ADR-017):
 * изображение — ссылка на мем, автор и кнопки (слот actions, ревью L8).
 * Положение и метку просмотра задаёт владелец (лента — style и children).
 */
export function PostCard({
  item,
  cardRef,
  style,
  index,
  onImageLoad,
  actions,
  children,
}: {
  item: CardPost;
  cardRef?: Ref<HTMLElement>;
  style?: CSSProperties;
  /** Позиция в ленте (aria-posinset), если карточка — часть role="feed". */
  index?: number;
  onImageLoad?: () => void;
  /** Кнопки в строке автора (лайк, сохранение, жалоба). */
  actions?: ReactNode;
  /** Внутри ссылки на изображение, поверх него (метка просмотра ленты). */
  children?: ReactNode;
}) {
  const id = useId();
  const { image } = item;
  return (
    <article
      ref={cardRef}
      aria-labelledby={`${id}-art ${id}-author`}
      className={styles.card}
      aria-posinset={index === undefined ? undefined : index + 1}
      aria-setsize={index === undefined ? undefined : -1}
      style={style}
    >
      <Link
        to={`/posts/${item.id}`}
        className={styles.art}
        style={{ aspectRatio: `${image.width} / ${image.height}` }}
      >
        <img
          id={`${id}-art`}
          src={image.url}
          alt={item.caption ?? "Изображение публикации"}
          width={image.width}
          height={image.height}
          onLoad={onImageLoad}
        />
        {children}
      </Link>
      <div className={styles.info}>
        <Link
          id={`${id}-author`}
          to={`/profiles/${item.author.id}`}
          className={styles.author}
        >
          @{item.author.nickname}
        </Link>
        {actions}
      </div>
    </article>
  );
}
