import { fail, ok } from "@k2b/stdlib";
import {
  type CapabilityExecutionContext,
  type CloudResourceView,
  defineCapabilities,
  UniversalSearchDataSchema,
  type UniversalSearchInput,
  UniversalSearchInputSchema,
} from "@k2b/cloud/contracts";
import { actionReview } from "@k2b/cloud/capabilities/server";
import { z } from "zod";
import { TodoIdSchema, TodoSchema, type Todo, type VisibleTodo } from "./contracts";
import { capabilityTodoContext, todosService } from "./service";
import { localizeError, messages } from "./i18n";

const TodoReadInputSchema = z
  .object({ id: TodoIdSchema.describe("Todo ID returned by todo.search or a todos.todo ref.") })
  .strict();
/** The todo itself is the Action's target, beside the input. */
const TodoSetCompletedInputSchema = z
  .object({
    completed: z.boolean().describe("True to complete the todo; false to reopen it."),
    expectedUpdatedAt: z.string().datetime().describe("updatedAt returned by todo.read before review."),
  })
  .strict();
const href = (id: string) => `/app/todos/${encodeURIComponent(id)}`;
export const toTodoData = ({ permission: _permission, ...todo }: VisibleTodo): Todo => todo;

/** Review sentences per presentation locale; `{todo}` is the todo's title. */
export const completionForms = {
  en: {
    complete: {
      locale: "en",
      sentence: { action: "Complete {todo}", running: "Completing {todo}", done: "Completed {todo}", confirm: "Complete", decline: "Keep open" },
    },
    reopen: {
      locale: "en",
      sentence: { action: "Reopen {todo}", running: "Reopening {todo}", done: "Reopened {todo}", confirm: "Reopen", decline: "Keep completed" },
    },
  },
  de: {
    complete: {
      locale: "de",
      sentence: { action: "{todo} erledigen", running: "{todo} wird erledigt", done: "{todo} erledigt", confirm: "Erledigen", decline: "Offen lassen" },
    },
    reopen: {
      locale: "de",
      sentence: {
        action: "{todo} wieder öffnen",
        running: "{todo} wird wieder geöffnet",
        done: "{todo} wieder geöffnet",
        confirm: "Wieder öffnen",
        decline: "Erledigt lassen",
      },
    },
  },
} as const;

export const completionFormsFor = (locale: string, completed: boolean) => {
  const catalog = locale.toLowerCase().split("-")[0] === "de" ? completionForms.de : completionForms.en;
  return completed ? catalog.complete : catalog.reopen;
};

const targetId = (context: CapabilityExecutionContext): string | null =>
  context.target?.type === "todos.todo" ? context.target.id : null;

const runSearch = async (input: UniversalSearchInput, context: CapabilityExecutionContext) => {
  const ctx = capabilityTodoContext(context);
  if (!ctx.ok) return fail(localizeError(ctx.error, context.locale));
  const { t } = messages.resolve([context.locale]);
  const result = await todosService.list({ ctx: ctx.data, status: "all", query: input.query, limit: input.limit });
  if (!result.ok) return fail(localizeError(result.error, context.locale));
  const data: CloudResourceView[] = result.data.items.map((todo) => ({
    ref: { type: "todos.todo", id: todo.id },
    title: todo.title,
    preview: todo.completed ? t.completed : t.open,
    icon: todo.completed ? "ti ti-circle-check" : "ti ti-circle",
    priority: todo.completed ? 3 : 7,
    metadata: [
      { label: t.status, value: todo.completed ? t.completed : t.open },
      { label: t.permission, value: t[todo.permission] },
    ],
    links: [{ rel: "open", href: href(todo.id) }],
  }));
  return ok({ data });
};

const runRead = async (input: z.infer<typeof TodoReadInputSchema>, context: CapabilityExecutionContext) => {
  const ctx = capabilityTodoContext(context);
  if (!ctx.ok) return fail(localizeError(ctx.error, context.locale));
  const result = await todosService.read({ id: input.id, ctx: ctx.data });
  if (!result.ok) return fail(localizeError(result.error, context.locale));
  return ok({
    data: toTodoData(result.data),
    refs: [{ type: "todos.todo" as const, id: result.data.id }],
    links: [{ rel: "open" as const, href: href(result.data.id) }],
  });
};

const reviewSetCompleted = async (input: z.infer<typeof TodoSetCompletedInputSchema>, context: CapabilityExecutionContext) => {
  const ctx = capabilityTodoContext(context);
  if (!ctx.ok) return fail(localizeError(ctx.error, context.locale));
  const id = targetId(context);
  const { t } = messages.resolve([context.locale]);
  if (!id) return fail({ code: "BAD_INPUT", message: t.badInput, status: 400 });
  const result = await todosService.read({ id, ctx: ctx.data });
  if (!result.ok) return fail(localizeError(result.error, context.locale));
  if (result.data.updatedAt !== input.expectedUpdatedAt) {
    return fail({ code: "CONFLICT", message: t.conflict, status: 409 });
  }
  return ok(
    actionReview(
      completionFormsFor(context.locale, input.completed),
      { todo: { kind: "object", title: result.data.title, ref: { type: "todos.todo", id: result.data.id }, icon: "ti ti-checklist" } },
      { scope: `todo:${result.data.id}`, links: [{ rel: "open", href: href(result.data.id) }] },
    ),
  );
};

const runSetCompleted = async (input: z.infer<typeof TodoSetCompletedInputSchema>, context: CapabilityExecutionContext) => {
  const ctx = capabilityTodoContext(context);
  if (!ctx.ok) return fail(localizeError(ctx.error, context.locale));
  const id = targetId(context);
  const { t } = messages.resolve([context.locale]);
  if (!id) return fail({ code: "BAD_INPUT", message: t.badInput, status: 400 });
  const result = await todosService.setCompleted({
    id,
    completed: input.completed,
    expectedUpdatedAt: input.expectedUpdatedAt,
    locale: context.locale,
    ctx: ctx.data,
  });
  if (!result.ok) return fail(localizeError(result.error, context.locale));
  return ok({
    data: result.data,
    summary: input.completed ? t.completedNamed({ title: result.data.title }) : t.reopenedNamed({ title: result.data.title }),
    refs: [{ type: "todos.todo" as const, id: result.data.id }],
    links: [{ rel: "open" as const, href: href(result.data.id) }],
  });
};

export const todosCapabilities = defineCapabilities({
  protocolVersion: 2,
  presentation: {
    baseLocale: "en",
    translations: { de: {
      types: { todo: { title: "Aufgabe", description: "Eine Aufgabe mit geregeltem Zugriff." } },
      queries: {
        "todo.search": { title: "Aufgaben suchen", description: "Sucht zugängliche Aufgaben anhand ihres Titels.",
          searchTags: { todo: { title: "Aufgaben", description: "Nur Aufgaben anzeigen." } },
        },
        "todo.read": { title: "Aufgabe lesen", description: "Liest eine Aufgabe aus den Suchergebnissen.",
          input: { id: "Aufgaben-ID aus todo.search oder einer todos.todo-Referenz." },
        },
      },
      actions: { "todo.set-completed": {
        title: "Erledigungsstatus ändern", description: "Erledigt eine zugängliche Aufgabe oder öffnet sie wieder.",
        input: {
          completed: "True zum Erledigen, false zum erneuten Öffnen der Aufgabe.",
          expectedUpdatedAt: "updatedAt aus todo.read vor der Prüfung.",
        },
      } },
    } },
  },
  types: {
    todo: {
      title: "Todo",
      description: "A permission-scoped task.",
      icon: "ti ti-checklist",
      reader: "todo.read",
    },
  },
  queries: {
    "todo.search": {
      title: "Search todos",
      description: "Find accessible todos by title.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: {
        tags: [{ tag: "todo", title: "Todos", description: "Show todos only.", aliases: ["task", "tasks"] }],
      },
      run: runSearch,
    },
    "todo.read": {
      title: "Read todo",
      description: "Read one todo returned by todo.search.",
      input: TodoReadInputSchema,
      data: TodoSchema,
      openWorld: false,
      run: runRead,
    },
  },
  actions: {
    "todo.set-completed": {
      target: "todo",
      title: "Set todo completion",
      description: "Complete or reopen an accessible todo.",
      input: TodoSetCompletedInputSchema,
      data: TodoSchema,
      // Completing and reopening are reversible status changes, not destructive.
      destructive: false,
      openWorld: false,
      idempotency: "none",
      // Everyone who shares the todo sees the new status.
      policy: { silent: "shared" },
      review: reviewSetCompleted,
      run: runSetCompleted,
    },
  },
});
