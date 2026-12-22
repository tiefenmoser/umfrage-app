import { auth, type AuthContext } from "@k2b/cloud/server";
import { Hono } from "hono";
import { ssr } from "../config";
import { editorPage, fillPage, listPage, resultsPage, sharePage } from "./pages";

// Signed-out callers go to sign-in and back; a signed-in caller the app refuses gets a 403 page, not a login loop.
const signedIn = auth.requireRole("authenticated", ssr.access);

/** Page routes under `/app/forms`; fixed routes before dynamic ones. */
export default new Hono<AuthContext>()
  .get("/", signedIn, ...listPage)
  .get("/:id", signedIn, ...editorPage)
  .get("/:id/share", signedIn, ...sharePage)
  .get("/:id/results", signedIn, ...resultsPage)
  .get("/*", signedIn, (c) => ssr.error(c, 404));

/**
 * Anonymous-facing pages under `/share/forms` (`access.publicRoutes`): open to
 * everyone, the token decides. Anything else below the prefix is the same 404.
 */
export const shareRoutes = new Hono<AuthContext>()
  .get("/:token", auth.requireRole("*"), ...fillPage)
  .get("/*", auth.requireRole("*"), (c) => ssr.error(c, 404));
