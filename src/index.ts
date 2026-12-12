import { middleware, type AuthContext } from "@k2b/cloud/server";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import apiRoutes from "./api";
import { todosCapabilities } from "./capabilities";
import { app } from "./config";
import pageRoutes from "./frontend";
import { todosHelp } from "./help";
import { migrate } from "./migrate";
import wsRoutes from "./ws";

const router = new Hono<AuthContext>()
  .use("*", middleware.logger())
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/api/todos/ws", wsRoutes)
  .route("/api/todos", apiRoutes)
  .route("/app/todos", pageRoutes);

const result = await app.start({
  port: Number(process.env.PORT ?? 3000),
  fetch: router.fetch,
  openapi: apiRoutes,
  capabilities: todosCapabilities,
  help: todosHelp,
  lifecycle: { setup: migrate },
});

export default { ...result, websocket };

export type { ApiType } from "./api";
