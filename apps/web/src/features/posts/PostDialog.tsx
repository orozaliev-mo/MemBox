import { useEffect, useId, useRef, type ReactNode } from "react";
import { Button } from "../../ui/Button/Button";
import { Icon } from "../../ui/Icon/Icon";
import styles from "./posts.module.css";

interface PostDialogProps {
  open: boolean;
  title: string;
  onClose: () => void;
  /** Запрос в полёте: Escape и «Закрыть» не действуют, закрыть может только владелец. */
  locked?: boolean;
  children: ReactNode;
}

/**
 * Модальный диалог прототипа (openDialog в app.js) на нативном <dialog>:
 * фокус внутри, Escape и «Закрыть». Содержимое отрисовывается только в
 * открытом диалоге; состояние формы хранит владелец.
 */
export function PostDialog({
  open,
  title,
  onClose,
  locked = false,
  children,
}: PostDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.hasAttribute("open")) dialog.showModal();
    if (!open && dialog.hasAttribute("open")) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(event) => locked && event.preventDefault()}
    >
      {open && (
        <>
          <div className={styles.dialogHead}>
            <h2 id={titleId} className={styles.dialogTitle}>
              {title}
            </h2>
            <Button
              variant="icon"
              aria-label="Закрыть"
              disabled={locked}
              onClick={onClose}
            >
              <Icon name="close" />
            </Button>
          </div>
          {children}
        </>
      )}
    </dialog>
  );
}
