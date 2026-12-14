import type { Session } from "../types";

// Минимальные фикстуры сессии по схеме Session. Фикстуры экранов
// добавляют задачи экранов рядом со своими областями.

export const fixtureGuestSession: Session = {
  authenticated: false,
  csrfToken: "fixture-csrf-guest",
  expiresAt: "2026-12-31T12:00:00Z",
};

export const fixtureMemberSession: Session = {
  authenticated: true,
  csrfToken: "fixture-csrf-member",
  expiresAt: "2026-12-31T12:00:00Z",
  user: {
    id: "00000000-0000-4000-8000-00000000f1f1",
    nickname: "fixture-member",
  },
  role: "member",
  interestsDone: true,
};
