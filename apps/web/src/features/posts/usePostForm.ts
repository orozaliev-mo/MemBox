import { useEffect, useRef, useState, type ReactNode } from "react";
import { postError } from "./post";

/**
 * Состояние формы публикации и правки: ошибки по полям, общий текст,
 * фокус на первое поле с ошибкой или на текст, блокировка на Retry-After
 * (429) и защита от повторного нажатия во время запроса. Ввод хранит
 * владелец формы и при ошибке не сбрасывает.
 */
export function usePostForm() {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<ReactNode>("");
  const [waitSeconds, setWaitSeconds] = useState(0);
  const [focusRequest, setFocusRequest] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const messageRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (!focusRequest) return;
    const invalid = formRef.current?.querySelector<HTMLElement>(
      '[aria-invalid="true"], [data-invalid] button',
    );
    const text = messageRef.current?.textContent ? messageRef.current : null;
    (invalid ?? text)?.focus();
  }, [focusRequest]);

  useEffect(() => {
    if (!waitSeconds) return;
    const timer = setTimeout(() => setWaitSeconds(0), waitSeconds * 1000);
    return () => clearTimeout(timer);
  }, [waitSeconds]);

  function show(fieldErrors: Record<string, string>, text: ReactNode = "") {
    setErrors(fieldErrors);
    setMessage(text);
    setFocusRequest((n) => n + 1);
  }

  /** Ошибка сервера: 413/415/422 — у поля, остальное — общим текстом. */
  function fail(error: unknown) {
    const result = postError(error);
    if (result.retryAfterSeconds) setWaitSeconds(result.retryAfterSeconds);
    if (result.field) show({ [result.field]: result.message });
    else show({}, result.message);
  }

  async function run(task: () => Promise<void>) {
    if (busy.current || waitSeconds) return;
    busy.current = true;
    setPending(true);
    try {
      await task();
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return {
    pending,
    locked: waitSeconds > 0,
    errors,
    message,
    show,
    fail,
    run,
    formRef,
    messageRef,
  };
}
