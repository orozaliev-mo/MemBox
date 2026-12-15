// Клиентская проверка не строже серверной (apps/api/.../validation.ts, MB-102):
// длины — в кодовых точках, как на сервере, эмодзи — один символ.

export const fieldTexts = {
  email: "Проверьте адрес почты.",
  password: "Пароль — от 15 до 128 символов.",
  nickname: "Ник — от 1 до 32 символов, без управляющих символов.",
};

const length = (value: string) => [...value].length;
const controlChars = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u;

export function emailError(input: HTMLInputElement | null, value: string) {
  if (!value) return "Введите почту.";
  // Формат проверяет браузер (type=email): те же символы и метки домена, что у сервера.
  return input?.validity.typeMismatch ? fieldTexts.email : undefined;
}

export function passwordError(password: string) {
  const n = length(password);
  return n < 15 || n > 128 ? fieldTexts.password : undefined;
}

export function nicknameError(nickname: string) {
  const n = length(nickname.trim());
  return n < 1 || n > 32 || controlChars.test(nickname)
    ? fieldTexts.nickname
    : undefined;
}
