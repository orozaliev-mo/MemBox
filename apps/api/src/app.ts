import express, { type Router } from "express";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { handleApiError, HttpError } from "./http/errors.ts";
import { getPrisma } from "./db/client.ts";
import { accountsRouter } from "./modules/accounts/router.ts";
import { interestsRouter } from "./modules/feed/views/interests.ts";
import { viewsRouter } from "./modules/feed/views/views.ts";
import { pagesRouter } from "./modules/feed/pages.ts";
import { catalogRouter } from "./modules/catalog/catalog.ts";
import { collectionsRouter } from "./modules/library/collections/collections.ts";
import { libraryQueriesRouter } from "./modules/library/queries/queries.ts";
import { moderationRouter } from "./modules/moderation/reports.ts";
import { reactionsRouter } from "./modules/library/reactions/reactions.ts";
import { postsRouter, sharedStorage } from "./modules/posts/posts.ts";
import { searchRouter } from "./modules/discovery/search.ts";
import { profilesRouter } from "./modules/profiles/profiles.ts";
import { reviewImageRouter } from "./modules/media/review.ts";

const webDist = fileURLToPath(new URL("../../web/dist/", import.meta.url));

export function createApp(
  apiRouters: readonly Router[] = [],
  client = getPrisma,
  storage = sharedStorage,
) {
  const app = express();
  app.disable("x-powered-by");
  if (process.env.RENDER === "true") app.set("trust proxy", 1);

  const api = express.Router();
  api.use((_request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
  });
  api.get("/health", (_request, response) => {
    response.json({ status: "ok" });
  });
  api.use(accountsRouter(client));
  api.use(interestsRouter(client));
  api.use(viewsRouter(client));
  api.use(pagesRouter(client));
  api.use(catalogRouter(client));
  api.use(postsRouter(client, storage));
  api.use(reactionsRouter(client));
  api.use(libraryQueriesRouter(client));
  api.use(collectionsRouter(client));
  api.use(moderationRouter(client));
  api.use(searchRouter(client));
  api.use(profilesRouter(client));
  api.use(reviewImageRouter(client, storage));
  for (const router of apiRouters) {
    api.use(router);
  }
  api.use((_request, _response, next) => {
    next(new HttpError("NOT_FOUND"));
  });
  api.use(handleApiError);
  app.use("/api", api);

  app.use(express.static(webDist));
  app.get("/{*path}", (request, response) => {
    if (request.accepts("html")) response.sendFile(join(webDist, "index.html"));
    else response.sendStatus(404);
  });
  return app;
}

export const app = createApp();
