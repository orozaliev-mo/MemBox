export type SessionContext =
  | { authenticated: false; expiresAt: Date }
  | {
      authenticated: true;
      expiresAt: Date;
      userId: string;
      role: "member" | "moderator";
    };

declare module "express-serve-static-core" {
  interface Locals {
    // Absence means the request has no resolved session context.
    session?: SessionContext;
  }
}
