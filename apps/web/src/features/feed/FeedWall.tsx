import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import { Link } from "react-router";
import type { Post } from "../posts/post";
import { placeCards } from "./feed";
import styles from "./feed.module.css";

/** DESIGN.md: до 720 px — две колонки через 6 px, шире — по прототипу Grid. */
const MOBILE = 720;
const MIN_COLUMN = 195;
/** Высота строки автора, совпадает с .author в feed.module.css. */
const INFO = 36;

/**
 * Колонки ленты. Разметка идёт в порядке выдачи (Tab и экранный диктор
 * читают по выдаче), положение — абсолютное из placeCards: карточка уходит
 * в более короткую колонку по width/height из ответа, высота контейнера
 * известна до загрузки изображений. Подгрузка не сдвигает показанные карточки.
 */
export function FeedWall({
  items,
  landmarkRef,
  onView,
  onLayout,
}: {
  items: Post[];
  /** Ориентир подгрузки — предпоследняя карточка (единственная при одной). */
  landmarkRef: Ref<HTMLElement>;
  onView: (postId: string) => void;
  /** Измеренная раскладка применена к DOM (до отрисовки кадра). */
  onLayout: () => void;
}) {
  const wallRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const wall = wallRef.current!;
    setWidth(wall.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(wall.clientWidth));
    observer.observe(wall);
    return () => observer.disconnect();
  }, []);

  const mobile = window.innerWidth <= MOBILE;
  const gap = mobile ? 6 : 10;
  const cols = mobile
    ? 2
    : Math.max(2, Math.floor((width + gap) / (MIN_COLUMN + gap)));
  const layout = placeCards(
    items.map((item) => item.image),
    cols,
    width,
    gap,
    INFO,
  );

  const latest = useRef({ onView, onLayout });
  latest.current = { onView, onLayout };
  // До измерения ширины (0) высота неверна — позицию не восстанавливать.
  useLayoutEffect(() => {
    if (width > 0) latest.current.onLayout();
  }, [width, layout.height]);

  // Середина изображения в окне — просмотр; метка больше не нужна.
  const observer = useRef<IntersectionObserver | null>(null);
  useEffect(() => () => observer.current?.disconnect(), []);
  const observeMiddle = useCallback((marker: HTMLElement | null) => {
    if (!marker) return;
    observer.current ??= new IntersectionObserver((entries, self) => {
      for (const entry of entries)
        if (entry.isIntersecting) {
          self.unobserve(entry.target);
          latest.current.onView((entry.target as HTMLElement).dataset.view!);
        }
    });
    observer.current.observe(marker);
  }, []);

  const landmark = Math.max(0, items.length - 2);
  return (
    <div
      ref={wallRef}
      className={styles.wall}
      style={{ height: layout.height }}
    >
      {items.map((item, index) => (
        <Card
          key={item.id}
          item={item}
          index={index}
          place={layout.cards[index]!}
          cardRef={index === landmark ? landmarkRef : undefined}
          observeMiddle={observeMiddle}
        />
      ))}
    </div>
  );
}

function Card({
  item,
  index,
  place,
  cardRef,
  observeMiddle,
}: {
  item: Post;
  index: number;
  place: { left: number; top: number; width: number };
  cardRef: Ref<HTMLElement> | undefined;
  observeMiddle: (marker: HTMLElement | null) => void;
}) {
  // Загрузка сама по себе просмотр не создаёт: метка середины появляется
  // только у загруженного изображения и наблюдается до первого пересечения.
  const [loaded, setLoaded] = useState(false);
  const id = useId();
  const { image } = item;
  return (
    <article
      ref={cardRef}
      aria-labelledby={`${id}-art ${id}-author`}
      className={styles.card}
      aria-posinset={index + 1}
      aria-setsize={-1}
      style={{ left: place.left, top: place.top, width: place.width }}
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
          onLoad={() => setLoaded(true)}
        />
        {loaded && (
          <span
            ref={observeMiddle}
            className={styles.middle}
            data-view={item.id}
          />
        )}
      </Link>
      <Link
        id={`${id}-author`}
        to={`/profiles/${item.author.id}`}
        className={styles.author}
      >
        @{item.author.nickname}
      </Link>
    </article>
  );
}
