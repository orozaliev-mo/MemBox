import {
  ApiError,
  RequestNotSentError,
  isOutcomeUnknown,
} from "../../api/errors";

export interface FormError {
  message: string;
  field?: string;
  retryAfterSeconds?: number;
}

/** Тексты конкретной формы: по статусу, по полю 422, при неизвестном исходе. */
export interface FormTexts {
  status?: Partial<Record<number, string>>;
  unknown?: string;
  fields?: Record<string, string>;
}

function wait(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (!minutes) return `${rest} с`;
  return rest ? `${minutes} мин ${rest} с` : `${minutes} мин`;
}

/**
 * Текст ошибки для формы. Сообщения сервера не показываются: они бывают
 * пустыми или техническими, а 401 и 409 не должны уточнять, что неверно.
 */
export function formError(error: unknown, texts: FormTexts = {}): FormError {
  if (error instanceof RequestNotSentError)
    return { message: "Запрос не отправлен. Повторите действие." };
  if (isOutcomeUnknown(error))
    return {
      message:
        texts.unknown ??
        "Ответ сервера не получен. Проверьте подключение и повторите действие.",
    };
  if (error instanceof ApiError) {
    if (error.status === 429) {
      const seconds = error.retryAfterSeconds;
      return seconds
        ? {
            message: `Слишком много попыток. Повторите через ${wait(seconds)}.`,
            retryAfterSeconds: seconds,
          }
        : { message: "Слишком много попыток. Повторите позже." };
    }
    const fieldText = error.field && texts.fields?.[error.field];
    if (error.status === 422 && fieldText)
      return { message: fieldText, field: error.field };
    if (error.status === 422) return { message: "Проверьте данные формы." };
    const statusText = texts.status?.[error.status];
    if (statusText) return { message: statusText };
  }
  return { message: "Не удалось выполнить действие. Повторите позже." };
}
