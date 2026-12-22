import { Hono } from "hono";
import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import { auth, getUserBackedActor, jsonResponse, middleware, rateLimit, v, type AuthContext } from "@k2b/cloud/server";
import { PublicFormSchema, SubmitResponseSchema, SubmitResultSchema, TokenParamSchema } from "../contracts";
import { respondingService, type Respondent } from "../service";
import { ErrorWithFieldsSchema, respond } from "./shared";

// Cloud's `limitPerSecond` is the number of requests allowed per `windowSecs` window.
/** Visitors read a form at most this often per IP and window. */
const READ_LIMIT = { keyBy: "ip", limitPerSecond: 120, windowSecs: 60 } as const;
/** Submissions and edits per IP and window. */
const WRITE_LIMIT = { keyBy: "ip", limitPerSecond: 20, windowSecs: 600 } as const;

/**
 * The person behind a request, if signed in. The service reads it only for a
 * tracked form; an anonymous form never stores it.
 */
const respondentOf = (c: Parameters<typeof getUserBackedActor>[0]): Respondent => {
  const user = getUserBackedActor(c);
  return user ? { userId: user.id } : null;
};

const writeErrors = {
  400: jsonResponse(ErrorWithFieldsSchema, "Answers need attention"),
  401: jsonResponse(ErrorResponseSchema, "This form records who answers: sign in first"),
  404: jsonResponse(ErrorResponseSchema, "Form not found"),
  409: jsonResponse(ErrorResponseSchema, "Form closed, full, or already answered"),
  429: jsonResponse(ErrorResponseSchema, "Too many requests"),
  500: jsonResponse(ErrorResponseSchema, "Response could not be saved"),
};

/**
 * Routes behind a share link (`access.publicRoutes`). `requireRole("*")` resolves a
 * session if there is one and admits everyone; the token decides the rest.
 * Cookie-authenticated writes keep Cloud's origin guard.
 */
export const publicApi = new Hono<AuthContext>()
  .use("*", auth.requireRole("*"))
  .get(
    "/:token",
    middleware.openapi({
      tags: ["Forms (public)"],
      summary: "Open a shared form",
      responses: {
        200: jsonResponse(PublicFormSchema, "The published form"),
        400: jsonResponse(ErrorResponseSchema, "Invalid link"),
        404: jsonResponse(ErrorResponseSchema, "Form not found"),
        429: jsonResponse(ErrorResponseSchema, "Too many requests"),
        500: jsonResponse(ErrorResponseSchema, "Form could not be loaded"),
      },
    }),
    rateLimit(READ_LIMIT),
    v("param", TokenParamSchema),
    async (c) => respond(c, respondingService.readPublic({ token: c.req.valid("param").token, respondent: respondentOf(c) })),
  )
  .post(
    "/:token/responses",
    middleware.openapi({
      tags: ["Forms (public)"],
      summary: "Answer a shared form",
      responses: { 201: jsonResponse(SubmitResultSchema, "Response saved"), ...writeErrors },
    }),
    rateLimit(WRITE_LIMIT),
    v("param", TokenParamSchema),
    v("json", SubmitResponseSchema),
    async (c) =>
      respond(
        c,
        respondingService.submit({ token: c.req.valid("param").token, answers: c.req.valid("json").answers, respondent: respondentOf(c) }),
        201,
      ),
  )
  .put(
    "/:token/responses/mine",
    middleware.openapi({
      tags: ["Forms (public)"],
      summary: "Change one's own response to a tracked form",
      responses: { 200: jsonResponse(SubmitResultSchema, "Response updated"), ...writeErrors },
    }),
    rateLimit(WRITE_LIMIT),
    v("param", TokenParamSchema),
    v("json", SubmitResponseSchema),
    async (c) =>
      respond(
        c,
        respondingService.updateOwn({ token: c.req.valid("param").token, answers: c.req.valid("json").answers, respondent: respondentOf(c) }),
      ),
  );
