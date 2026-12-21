import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { Result } from "@k2b/stdlib";
import { z } from "zod";
import {
  AccessEntrySchema,
  ErrorResponseSchema,
  MessageResponseSchema,
  type WidgetResponse,
} from "@k2b/cloud/contracts";
import {
  auth,
  expectUserBackedActor,
  jsonResponse,
  middleware,
  respond as respondResult,
  respondMessage as respondResultMessage,
  getLocale,
  rateLimit,
  v,
  type AuthContext,
} from "@k2b/cloud/server";
import {
  CreateTodoSchema,
  GrantAccessSchema,
  SetTodoCompletedSchema,
  TodoAccessListSchema,
  TodoAccessParamSchema,
  TodoListQuerySchema,
  TodoListResponseSchema,
  TodoParamSchema,
  TodoSchema,
  UpdateAccessSchema,
  UpdateTodoSchema,
  VisibleTodoSchema,
} from "../contracts";
import { createTodoContext, todoAccessService, todosService, type TodoContext } from "../service";
import { localizeResult, messages } from "../i18n";

/** The app's own request variable: one permission context per request, created after authentication. */
type TodosEnv = { Variables: AuthContext["Variables"] & { todo: TodoContext } };

const todoContext = createMiddleware<TodosEnv>(async (c, next) => {
  c.set("todo", createTodoContext(auth.getAuthority(c), c.req.raw.signal));
  await next();
});

const respond = <T>(c: Context<TodosEnv>, result: Result<T> | Promise<Result<T>>, status?: 201) =>
  respondResult(c, Promise.resolve(result).then((value) => localizeResult(value, getLocale(c))), status);
const respondMessage = (c: Context<TodosEnv>, result: Result<void> | Promise<Result<void>>, message: string) =>
  respondResultMessage(c, Promise.resolve(result).then((value) => localizeResult(value, getLocale(c))), message);

const WidgetResponseSchema = z
  .object({
    title: z.string(),
    icon: z.string(),
    href: z.string(),
    blocks: z.tuple([
      z.object({
        kind: z.literal("stat"),
        value: z.number().int().nonnegative(),
        label: z.string(),
        accent: z.object({ tone: z.literal("blue"), icon: z.string() }),
      }),
      z.object({
        kind: z.literal("list"),
        items: z.array(z.object({ label: z.string(), href: z.string() })),
        emptyMessage: z.string(),
      }),
    ]),
  })
  .strict();

const authErrors = {
  401: jsonResponse(ErrorResponseSchema, "Authentication required"),
  403: jsonResponse(ErrorResponseSchema, "Access denied"),
};
const resourceErrors = {
  400: jsonResponse(ErrorResponseSchema, "Invalid request"),
  ...authErrors,
  404: jsonResponse(ErrorResponseSchema, "Todo not found"),
};
const mutationErrors = {
  ...resourceErrors,
  409: jsonResponse(ErrorResponseSchema, "Todo changed or access conflicts"),
  500: jsonResponse(ErrorResponseSchema, "Operation failed"),
};

const api = new Hono<TodosEnv>()
  .use("*", auth.requireRole("authenticated"))
  .use("*", rateLimit())
  .use("*", todoContext)
  .get(
    "/widget/open",
    middleware.openapi({
      tags: ["Todos"],
      summary: "Render the open Todos dashboard widget",
      responses: {
        200: jsonResponse(WidgetResponseSchema, "Open Todos widget"),
        ...authErrors,
        500: jsonResponse(ErrorResponseSchema, "Todos could not be loaded"),
      },
    }),
    async (c) => {
      const { t } = messages.resolve([getLocale(c)]);
      const result = await todosService.list({ ctx: c.get("todo"), status: "open", limit: 5 });
      if (!result.ok) return respond(c, result);
      const body: WidgetResponse = {
        title: t.openTodos,
        icon: "ti ti-checklist",
        href: "/app/todos",
        blocks: [
          {
            kind: "stat",
            value: result.data.total,
            label: t.visibleOpen,
            accent: { tone: "blue", icon: "ti ti-list-check" },
          },
          {
            kind: "list",
            items: result.data.items.map((todo) => ({
              label: todo.title,
              href: `/app/todos/${encodeURIComponent(todo.id)}`,
            })),
            emptyMessage: t.nothingOpen,
          },
        ],
      };
      return c.json(body);
    },
  )
  .get(
    "/",
    middleware.openapi({
      tags: ["Todos"],
      summary: "List visible todos",
      responses: {
        200: jsonResponse(TodoListResponseSchema, "Visible todos"),
        400: jsonResponse(ErrorResponseSchema, "Invalid query"),
        ...authErrors,
        500: jsonResponse(ErrorResponseSchema, "Todos could not be loaded"),
      },
    }),
    v("query", TodoListQuerySchema),
    async (c) =>
      respond(
        c,
        todosService.list({ ...c.req.valid("query"), ctx: c.get("todo") }),
      ),
  )
  .post(
    "/",
    middleware.openapi({
      tags: ["Todos"],
      summary: "Create a todo",
      responses: {
        201: jsonResponse(TodoSchema, "Todo created"),
        400: jsonResponse(ErrorResponseSchema, "Invalid input"),
        ...authErrors,
        500: jsonResponse(ErrorResponseSchema, "Todo could not be created"),
      },
    }),
    auth.requireUser(),
    v("json", CreateTodoSchema),
    async (c) =>
      respond(
        c,
        todosService.create({
          data: c.req.valid("json"),
          userId: expectUserBackedActor(c).id,
        }),
        201,
      ),
  )
  .get(
    "/:id",
    middleware.openapi({
      tags: ["Todos"],
      summary: "Read a todo",
      responses: { 200: jsonResponse(VisibleTodoSchema, "Todo details"), ...resourceErrors, 500: jsonResponse(ErrorResponseSchema, "Todo could not be read") },
    }),
    v("param", TodoParamSchema),
    async (c) =>
      respond(
        c,
        todosService.read({ id: c.req.valid("param").id, ctx: c.get("todo") }),
      ),
  )
  .patch(
    "/:id",
    middleware.openapi({
      tags: ["Todos"],
      summary: "Edit a todo title",
      responses: { 200: jsonResponse(TodoSchema, "Todo updated"), ...mutationErrors },
    }),
    v("param", TodoParamSchema),
    v("json", UpdateTodoSchema),
    async (c) => respond(c, todosService.rename({
      id: c.req.valid("param").id,
      ...c.req.valid("json"),
      ctx: c.get("todo"),
    })),
  )
  .patch(
    "/:id/completed",
    middleware.openapi({
      tags: ["Todos"],
      summary: "Set todo completion",
      responses: { 200: jsonResponse(TodoSchema, "Todo completion updated"), ...mutationErrors },
    }),
    v("param", TodoParamSchema),
    v("json", SetTodoCompletedSchema),
    async (c) =>
      respond(
        c,
        todosService.setCompleted({
          locale: getLocale(c),
          id: c.req.valid("param").id,
          ...c.req.valid("json"),
          ctx: c.get("todo"),
        }),
      ),
  )
  .get(
    "/:id/access",
    middleware.openapi({
      tags: ["Todos"],
      summary: "List todo access",
      responses: { 200: jsonResponse(TodoAccessListSchema, "Todo access entries"), ...resourceErrors, 500: jsonResponse(ErrorResponseSchema, "Todo access could not be read") },
    }),
    v("param", TodoParamSchema),
    async (c) =>
      respond(
        c,
        todoAccessService.list({ todoId: c.req.valid("param").id, ctx: c.get("todo") }),
      ),
  )
  .post(
    "/:id/access",
    middleware.openapi({
      tags: ["Todos"],
      summary: "Grant todo access",
      responses: { 201: jsonResponse(AccessEntrySchema, "Todo access granted"), ...mutationErrors },
    }),
    v("param", TodoParamSchema),
    v("json", GrantAccessSchema),
    async (c) =>
      respond(
        c,
        todoAccessService.grant({
          todoId: c.req.valid("param").id,
          ...c.req.valid("json"),
          ctx: c.get("todo"),
          requestId: c.req.header("x-request-id"),
          locale: getLocale(c),
        }),
        201,
      ),
  )
  .patch(
    "/:id/access/:accessId",
    middleware.openapi({
      tags: ["Todos"],
      summary: "Update todo access",
      responses: { 200: jsonResponse(MessageResponseSchema, "Todo access updated"), ...mutationErrors },
    }),
    v("param", TodoAccessParamSchema),
    v("json", UpdateAccessSchema),
    async (c) =>
      respondMessage(
        c,
        todoAccessService.update({
          todoId: c.req.valid("param").id,
          accessId: c.req.valid("param").accessId,
          permission: c.req.valid("json").permission,
          ctx: c.get("todo"),
          requestId: c.req.header("x-request-id"),
          locale: getLocale(c),
        }),
        messages.resolve([getLocale(c)]).t.accessUpdated,
      ),
  )
  .delete(
    "/:id/access/:accessId",
    middleware.openapi({
      tags: ["Todos"],
      summary: "Revoke todo access",
      responses: { 200: jsonResponse(MessageResponseSchema, "Todo access revoked"), ...mutationErrors },
    }),
    v("param", TodoAccessParamSchema),
    async (c) =>
      respondMessage(
        c,
        todoAccessService.revoke({
          todoId: c.req.valid("param").id,
          accessId: c.req.valid("param").accessId,
          ctx: c.get("todo"),
          requestId: c.req.header("x-request-id"),
          locale: getLocale(c),
        }),
        messages.resolve([getLocale(c)]).t.accessRevoked,
      ),
  );

export default api;
export type ApiType = typeof api;
