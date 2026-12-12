import { auth, type AuthContext } from "@k2b/cloud/server";
import { Hono } from "hono";
import page from "./page";
import { ssr } from "../config";

export default new Hono<AuthContext>()
  .get("/", auth.requireRole("authenticated", auth.redirectToLogin), ...page)
  .get("/:id", auth.requireRole("authenticated", auth.redirectToLogin), ...page)
  .get("/*", auth.requireRole("authenticated", auth.redirectToLogin), (c) => ssr.error(c, 404));
