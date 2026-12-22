import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import { auth, getUserBackedActor, jsonResponse, middleware, rateLimit, v, type AuthContext } from "@k2b/cloud/server";
import { PublicFormSchema, SubmitResponseSchema, SubmitResultSchema, TokenParamSchema } from "../contracts";
import { respondingService, type Respondent } from "../service";
import { ErrorWithFieldsSchema, respond } from "./shared";

// Cloud's `limitPerSecond` is the number of requests allowed per `windowSecs` window.
/** Visitors read a form at most this often per IP and window. */
const READ_LIMIT = { keyBy: "ip", limitPerSecond: 120, windowSecs: 60 } as const;
/** Submissions and edits of one signed-in person per window, wherever they are. */
const USER_WRITE_LIMIT = { keyBy: "user", limitPerSecond: 20, windowSecs: 600 } as const;
/**
 * Submissions of visitors without a session per IP and window. An office or a lecture hall
 * shares one address, so this leaves room for a room full of people; refused ones count too.
 */
const VISITOR_WRITE_LIMIT = { keyBy: "ip", limitPerSecond: 300, windowSecs: 600 } as const;

const limitUserWrites = rateLimit(USER_WRITE_LIMIT);
const limitVisitorWrites = rateLimit(VISITOR_WRITE_LIMIT);
/** Runs after `requireRole("*")`. The keys name a person or an address, never the form they answer. */
const limitWrites = createMiddleware<AuthContext>((c, next) => (getUserBackedActor(c) ? limitUserWrites(c, next) : limitVisitorWrites(c, next)));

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
    limitWrites,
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
    limitWrites,
    v("param", TokenParamSchema),
    v("json", SubmitResponseSchema),
    async (c) =>
      respond(
        c,
        respondingService.updateOwn({ token: c.req.valid("param").token, answers: c.req.valid("json").answers, respondent: respondentOf(c) }),
      ),
  );
