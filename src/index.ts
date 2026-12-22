import { middleware, type AuthContext } from "@k2b/cloud/server";
import { Hono } from "hono";
import apiRoutes from "./api";
import { app, SHARE_PREFIX } from "./config";
import pageRoutes, { shareRoutes } from "./frontend";
import { migrate } from "./migrate";
import { startLifecycle } from "./service";

const router = new Hono<AuthContext>()
  .use("*", middleware.logger())
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/api/forms", apiRoutes)
  .route("/app/forms", pageRoutes)
  .route(SHARE_PREFIX, shareRoutes);

let lifecycle: { stop(): Promise<void> } | null = null;

const result = await app.start({
  port: Number(process.env.PORT ?? 3000),
  fetch: router.fetch,
  openapi: apiRoutes,
  lifecycle: {
    setup: migrate,
    // Closes forms at their due date and hands them to the results job, which evaluates and announces.
    start: async () => {
      lifecycle = await startLifecycle();
    },
    stop: async () => {
      await lifecycle?.stop();
      lifecycle = null;
    },
  },
});

export default result;

export type { ApiType } from "./api";
