import { middleware, type AuthContext } from "@k2b/cloud/server";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import apiRoutes from "./api";
import { todosCapabilities } from "./capabilities";
import { app } from "./config";
import pageRoutes from "./frontend";
import { migrate } from "./migrate";
import { todosLive, todosLiveChannels } from "./service";

const router = new Hono<AuthContext>()
  .use("*", middleware.logger())
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  // The platform live socket: one per application, with the channels the service authorizes.
  .route("/api/todos/live", todosLive.routes(todosLiveChannels))
  .route("/api/todos", apiRoutes)
  .route("/app/todos", pageRoutes);

const result = await app.start({
  port: Number(process.env.PORT ?? 3000),
  fetch: router.fetch,
  openapi: apiRoutes,
  capabilities: todosCapabilities,
  lifecycle: { setup: migrate },
});

export default { ...result, websocket };

export type { ApiType } from "./api";
