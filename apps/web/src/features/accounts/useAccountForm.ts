import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useApiClient } from "../../api/ApiContext";
import type { ApiPath } from "../../api/apiPath";
import { ApiError, isOutcomeUnknown } from "../../api/errors";
import type { Session } from "../../api/types";
import { formError, type FormTexts } from "./formError";
import { readAccountState } from "./intent";

export type FieldErrors = Record<string, string>;

/**
 * Отправка формы входа или регистрации. Ошибки — по полям или общим текстом,
 * фокус — на первое поле с ошибкой или на общий текст. 429 блокирует отправку
 * на Retry-After. Повторное нажатие во время запроса ничего не отправляет.
 *
 * Успех: applySession (новая эпоха, форма перемонтируется) и в том же
 * обработчике переход к from с намерением в location.state (resume). Намерение и from
 * читаются из location.state, а не из состояния формы.
 */
export function useAccountForm(path: ApiPath, texts: FormTexts) {
  const api = useApiClient();
  const navigate = useNavigate();
  const location = useLocation();
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [waitSeconds, setWaitSeconds] = useState(0);
  // Поля в порядке формы: фокус уходит на первое с ошибкой.
  const fields = useRef<Record<string, HTMLInputElement | null>>({});
  const messageRef = useRef<HTMLParagraphElement>(null);
  const [focusRequest, setFocusRequest] = useState<{ field?: string }>();

  // Фокус после отрисовки: текст ошибки уже связан с полем.
  useEffect(() => {
    if (!focusRequest) return;
    const field = focusRequest.field && fields.current[focusRequest.field];
    (field || messageRef.current)?.focus();
  }, [focusRequest]);

  useEffect(() => {
    if (!waitSeconds) return;
    const timer = setTimeout(() => {
      setWaitSeconds(0);
      setMessage("");
    }, waitSeconds * 1000);
    return () => clearTimeout(timer);
  }, [waitSeconds]);

  function show(errors: FieldErrors, text: string) {
    setFieldErrors(errors);
    setMessage(text);
    const field = Object.keys(fields.current).find((name) => errors[name]);
    setFocusRequest(field ? { field } : text ? {} : undefined);
  }

  /** null — успех; иначе ошибка сервера или клиента. */
  async function submit(
    body: Record<string, string>,
    clientErrors: FieldErrors,
  ): Promise<unknown> {
    if (busy.current || waitSeconds) return undefined;
    if (Object.keys(clientErrors).length) {
      show(clientErrors, "");
      return undefined;
    }
    busy.current = true;
    setPending(true);
    try {
      const session = await api.post<Session>(path, body);
      const { intent, from } = readAccountState(location.state);
      api.applySession(session);
      const { epoch } = api.getSession();
      navigate(from ?? "/", {
        replace: true,
        state: intent ? { resume: intent, epoch } : null,
      });
      return null;
    } catch (error) {
      const result = formError(error, texts);
      if (result.retryAfterSeconds) setWaitSeconds(result.retryAfterSeconds);
      show(
        result.field ? { [result.field]: result.message } : {},
        result.field ? "" : result.message,
      );
      // Перечитать сессию без повтора POST (API.md): 401 бывает и без гостевой
      // сессии (истекла), а при неизвестном исходе вход мог состояться —
      // тогда намерение выполнит только «Продолжить» в SignedInPanel.
      if (
        isOutcomeUnknown(error) ||
        (error instanceof ApiError && error.status === 401)
      )
        void api.recheckSession().catch(() => undefined);
      return error;
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return {
    submit,
    pending,
    locked: waitSeconds > 0,
    message,
    messageRef,
    fieldErrors,
    field: (name: string) => fields.current[name] ?? null,
    fieldRef: (name: string) => (element: HTMLInputElement | null) => {
      fields.current[name] = element;
    },
  };
}
