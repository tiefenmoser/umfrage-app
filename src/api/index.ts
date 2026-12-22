import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { AccessEntrySchema, ErrorResponseSchema, MessageResponseSchema, type WidgetResponse } from "@k2b/cloud/contracts";
import { auth, expectUserBackedActor, getLocale, getUserBackedActor, jsonResponse, middleware, rateLimit, v, type AuthContext } from "@k2b/cloud/server";
import {
  CreateFormSchema,
  ExportQuerySchema,
  FormAccessListSchema,
  FormAccessParamSchema,
  FormDetailSchema,
  FormListQuerySchema,
  FormListResponseSchema,
  FormParamSchema,
  GrantAccessSchema,
  ReopenSchema,
  ResponsesPageSchema,
  ResponsesQuerySchema,
  ResultsSchema,
  SaveDraftSchema,
  ShareLinkSchema,
  ShareLinkStateSchema,
  TransitionSchema,
  UpdateAccessSchema,
  UpdateFormSchema,
  VisibleFormSchema,
} from "../contracts";
import { messages } from "../i18n";
import { createFormContext, formAccessService, formsService, linksService, resultsService, type FormContext } from "../service";
import { publicApi } from "./public";
import { authErrors, downloadBody, mutationErrors, resourceErrors, respond, respondMessage } from "./shared";

/** The app's own request variable: one permission context per request, created after authentication. */
type FormsEnv = { Variables: AuthContext["Variables"] & { form: FormContext } };

const formContext = createMiddleware<FormsEnv>(async (c, next) => {
  c.set("form", createFormContext(auth.getAuthority(c), c.req.raw.signal));
  await next();
});

const WidgetResponseSchema = z
  .object({
    title: z.string(),
    icon: z.string(),
    href: z.string(),
    blocks: z.tuple([
      z.object({ kind: z.literal("stat"), value: z.number().int().nonnegative(), label: z.string(), accent: z.object({ tone: z.literal("blue"), icon: z.string() }) }),
      z.object({ kind: z.literal("list"), items: z.array(z.object({ label: z.string(), href: z.string() })), emptyMessage: z.string() }),
    ]),
  })
  .strict();

const json = <S extends z.ZodType>(schema: S, description: string) => jsonResponse(schema, description);

/** Signed-in routes. Middleware stands before the routes; every handler validates with `v()` first. */
const signedIn = new Hono<FormsEnv>()
  .use("*", auth.requireRole("authenticated"))
  .use("*", rateLimit())
  .use("*", formContext)
  .get(
    "/widget/open",
    middleware.openapi({
      tags: ["Forms"],
      summary: "Render the open forms dashboard widget",
      responses: { 200: json(WidgetResponseSchema, "Open forms widget"), ...authErrors, 500: json(ErrorResponseSchema, "Forms could not be loaded") },
    }),
    async (c) => {
      const { t } = messages.resolve([getLocale(c)]);
      const result = await formsService.list({ ctx: c.get("form"), status: "open", limit: 5 });
      if (!result.ok) return respond(c, result);
      const body: WidgetResponse = {
        title: t.openForms,
        icon: "ti ti-forms",
        href: "/app/forms?status=open",
        blocks: [
          { kind: "stat", value: result.data.total, label: t.openForms, accent: { tone: "blue", icon: "ti ti-forms" } },
          {
            kind: "list",
            items: result.data.items.map((form) => ({ label: form.title, href: `/app/forms/${encodeURIComponent(form.id)}` })),
            emptyMessage: t.noOpenForms,
          },
        ],
      };
      return c.json(body);
    },
  )
  .get(
    "/",
    middleware.openapi({
      tags: ["Forms"],
      summary: "List visible forms",
      responses: { 200: json(FormListResponseSchema, "Visible forms"), 400: json(ErrorResponseSchema, "Invalid query"), ...authErrors, 500: json(ErrorResponseSchema, "Forms could not be loaded") },
    }),
    v("query", FormListQuerySchema),
    async (c) => respond(c, formsService.list({ ...c.req.valid("query"), ctx: c.get("form") })),
  )
  .post(
    "/",
    middleware.openapi({
      tags: ["Forms"],
      summary: "Create a form",
      responses: { 201: json(VisibleFormSchema, "Form created"), 400: json(ErrorResponseSchema, "Invalid input"), ...authErrors, 500: json(ErrorResponseSchema, "Form could not be created") },
    }),
    auth.requireUser(),
    v("json", CreateFormSchema),
    async (c) => respond(c, formsService.create({ data: c.req.valid("json"), userId: expectUserBackedActor(c).id, locale: getLocale(c) }), 201),
  )
  .get(
    "/:id",
    middleware.openapi({ tags: ["Forms"], summary: "Read a form with its draft", responses: { 200: json(FormDetailSchema, "Form details"), ...resourceErrors } }),
    v("param", FormParamSchema),
    async (c) => respond(c, formsService.read({ id: c.req.valid("param").id, ctx: c.get("form") })),
  )
  .patch(
    "/:id",
    middleware.openapi({ tags: ["Forms"], summary: "Edit a form's title, description, response mode or due date", responses: { 200: json(FormDetailSchema, "Form updated"), ...mutationErrors } }),
    v("param", FormParamSchema),
    v("json", UpdateFormSchema),
    async (c) => respond(c, formsService.update({ id: c.req.valid("param").id, ...c.req.valid("json"), ctx: c.get("form") })),
  )
  .delete(
    "/:id",
    middleware.openapi({ tags: ["Forms"], summary: "Delete a form and everything it collected", responses: { 200: json(MessageResponseSchema, "Form deleted"), ...mutationErrors } }),
    v("param", FormParamSchema),
    async (c) =>
      respondMessage(c, formsService.remove({ id: c.req.valid("param").id, ctx: c.get("form") }), messages.resolve([getLocale(c)]).t.formDeleted),
  )
  .put(
    "/:id/definition",
    middleware.openapi({ tags: ["Forms"], summary: "Save the draft of a form's questions", responses: { 200: json(FormDetailSchema, "Draft saved"), ...mutationErrors } }),
    v("param", FormParamSchema),
    v("json", SaveDraftSchema),
    async (c) => respond(c, formsService.saveDraft({ id: c.req.valid("param").id, ...c.req.valid("json"), ctx: c.get("form") })),
  )
  .post(
    "/:id/publish",
    middleware.openapi({ tags: ["Forms"], summary: "Publish the draft and open the form", responses: { 200: json(FormDetailSchema, "Form published"), ...mutationErrors } }),
    v("param", FormParamSchema),
    v("json", TransitionSchema),
    async (c) =>
      respond(
        c,
        formsService.publish({
          id: c.req.valid("param").id,
          ...c.req.valid("json"),
          ctx: c.get("form"),
          userId: getUserBackedActor(c)?.id ?? null,
        }),
      ),
  )
  .post(
    "/:id/close",
    middleware.openapi({ tags: ["Forms"], summary: "Close a form before its due date", responses: { 200: json(FormDetailSchema, "Form closed"), ...mutationErrors } }),
    v("param", FormParamSchema),
    v("json", TransitionSchema),
    async (c) => respond(c, formsService.close({ id: c.req.valid("param").id, ...c.req.valid("json"), ctx: c.get("form") })),
  )
  .post(
    "/:id/reopen",
    middleware.openapi({ tags: ["Forms"], summary: "Accept responses again until a new due date", responses: { 200: json(FormDetailSchema, "Form reopened"), ...mutationErrors } }),
    v("param", FormParamSchema),
    v("json", ReopenSchema),
    async (c) => respond(c, formsService.reopen({ id: c.req.valid("param").id, ...c.req.valid("json"), ctx: c.get("form") })),
  )
  .get(
    "/:id/link",
    middleware.openapi({ tags: ["Forms"], summary: "Read the form's share link", responses: { 200: json(ShareLinkStateSchema, "Share link"), ...resourceErrors } }),
    v("param", FormParamSchema),
    async (c) => respond(c, linksService.get({ id: c.req.valid("param").id, ctx: c.get("form") })),
  )
  .post(
    "/:id/link/rotate",
    middleware.openapi({
      tags: ["Forms"],
      summary: "Replace the share link; the old one stops working",
      responses: { 200: json(z.object({ link: ShareLinkSchema }).strict(), "New share link"), ...mutationErrors },
    }),
    v("param", FormParamSchema),
    async (c) => respond(c, linksService.rotate({ id: c.req.valid("param").id, ctx: c.get("form") })),
  )
  .get(
    "/:id/results",
    middleware.openapi({ tags: ["Forms"], summary: "Read the evaluation of a closed form", responses: { 200: json(ResultsSchema, "Evaluation"), ...mutationErrors } }),
    v("param", FormParamSchema),
    async (c) => respond(c, resultsService.results({ id: c.req.valid("param").id, ctx: c.get("form") })),
  )
  .get(
    "/:id/responses",
    middleware.openapi({ tags: ["Forms"], summary: "Page through the responses of a closed form", responses: { 200: json(ResponsesPageSchema, "Responses"), ...mutationErrors } }),
    v("param", FormParamSchema),
    v("query", ResponsesQuerySchema),
    async (c) => {
      const { respondents, ...page } = c.req.valid("query");
      return respond(
        c,
        resultsService.responses({
          id: c.req.valid("param").id,
          ...page,
          respondents: respondents === "true",
          ctx: c.get("form"),
          requestId: c.req.header("x-request-id"),
        }),
      );
    },
  )
  .get(
    "/:id/export",
    middleware.openapi({
      tags: ["Forms"],
      summary: "Export a closed form with its versions, evaluation and responses as JSON (forms.export/v1)",
      responses: { 200: json(z.record(z.string(), z.unknown()), "Export document"), ...mutationErrors },
    }),
    v("param", FormParamSchema),
    v("query", ExportQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const exported = await resultsService.exportForm({
        id: c.req.valid("param").id,
        responses: query.responses === "true",
        respondents: query.respondents === "true",
        ctx: c.get("form"),
        requestId: c.req.header("x-request-id"),
      });
      if (!exported.ok) return respond(c, exported);
      c.header("Content-Type", "application/json; charset=utf-8");
      c.header("Content-Disposition", `attachment; filename="${exported.data.filename}"`);
      c.header("Cache-Control", "no-store");
      return c.body(downloadBody(exported.data.chunks));
    },
  )
  .get(
    "/:id/access",
    middleware.openapi({ tags: ["Forms"], summary: "List who may see and edit the form", responses: { 200: json(FormAccessListSchema, "Access entries"), ...resourceErrors } }),
    v("param", FormParamSchema),
    async (c) => respond(c, formAccessService.list({ formId: c.req.valid("param").id, ctx: c.get("form") })),
  )
  .post(
    "/:id/access",
    middleware.openapi({ tags: ["Forms"], summary: "Grant access to the form", responses: { 201: json(AccessEntrySchema, "Access granted"), ...mutationErrors } }),
    v("param", FormParamSchema),
    v("json", GrantAccessSchema),
    async (c) =>
      respond(
        c,
        formAccessService.grant({
          formId: c.req.valid("param").id,
          ...c.req.valid("json"),
          ctx: c.get("form"),
          requestId: c.req.header("x-request-id"),
          locale: getLocale(c),
        }),
        201,
      ),
  )
  .patch(
    "/:id/access/:accessId",
    middleware.openapi({ tags: ["Forms"], summary: "Change access to the form", responses: { 200: json(MessageResponseSchema, "Access updated"), ...mutationErrors } }),
    v("param", FormAccessParamSchema),
    v("json", UpdateAccessSchema),
    async (c) =>
      respondMessage(
        c,
        formAccessService.update({
          formId: c.req.valid("param").id,
          accessId: c.req.valid("param").accessId,
          permission: c.req.valid("json").permission,
          ctx: c.get("form"),
          requestId: c.req.header("x-request-id"),
          locale: getLocale(c),
        }),
        messages.resolve([getLocale(c)]).t.accessUpdated,
      ),
  )
  .delete(
    "/:id/access/:accessId",
    middleware.openapi({ tags: ["Forms"], summary: "Revoke access to the form", responses: { 200: json(MessageResponseSchema, "Access revoked"), ...mutationErrors } }),
    v("param", FormAccessParamSchema),
    async (c) =>
      respondMessage(
        c,
        formAccessService.revoke({
          formId: c.req.valid("param").id,
          accessId: c.req.valid("param").accessId,
          ctx: c.get("form"),
          requestId: c.req.header("x-request-id"),
          locale: getLocale(c),
        }),
        messages.resolve([getLocale(c)]).t.accessRevoked,
      ),
  );

/**
 * The whole HTTP API below `/api/forms`. The public routes come first: their
 * handlers answer before the signed-in middleware would run.
 */
const api = new Hono<FormsEnv>().route("/public", publicApi).route("/", signedIn);

export default api;
export type ApiType = typeof api;
