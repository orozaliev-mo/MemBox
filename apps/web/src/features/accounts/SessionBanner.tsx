import { useState } from "react";
import { useApiClient, useSession } from "../../api/ApiContext";
import { Button } from "../../ui/Button/Button";
import styles from "./accounts.module.css";

/** Сессию не удалось подтвердить (ADR-010): ручная перепроверка без автоповторов. */
export function SessionBanner() {
  const api = useApiClient();
  const { status } = useSession();
  const [pending, setPending] = useState(false);

  async function recheck() {
    setPending(true);
    // Неудача оставляет unavailable и баннер.
    await api.recheckSession().catch(() => undefined);
    setPending(false);
  }

  // Живая область есть в дереве всегда: текст объявляется при появлении.
  // aria-live и aria-atomic — семантика role="status" без роли: вторая
  // пустая область status ломала бы getByRole("status") страниц (e2e).
  // Это сообщение, а не экран ошибки: публичные страницы работают (ADR-010).
  return (
    <div className={styles.banner} aria-live="polite" aria-atomic="true">
      {status === "unavailable" && (
        <>
          <p>Не удалось проверить сессию.</p>
          <Button
            variant="secondary"
            disabled={pending}
            onClick={() => void recheck()}
          >
            {pending ? "Проверяем…" : "Повторить"}
          </Button>
        </>
      )}
    </div>
  );
}
