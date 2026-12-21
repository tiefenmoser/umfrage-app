import { sql } from "@k2b/cloud";
import { authorizedId, createAccess, err, fail, ok, type PermissionLevel, type Result } from "@k2b/cloud/server";
import { logger, notifications } from "@k2b/cloud/services";
import { app } from "../config";
import type { CreateTodo, Todo, TodoListQuery, TodoListResponse, VisibleTodo } from "../contracts";
import { todoRepository } from "../data/todos";
import { lowerPermission, requestCollectionScope, transactionPermissions, type SqlExecutor, type TodoContext } from "./context";
import { publishTodoChange, wakeTodoLive } from "./live";
import { todoRule, type TodoProof } from "./rules";

const log = logger("todos");

const changedSinceReview = (): Result<never> => fail({ code: "CONFLICT", message: "Todo changed since it was reviewed", status: 409 });

// Private readers and writers accept only a proof for the level they need.
const readAuthorized = (target: TodoProof<"read">, db: SqlExecutor = sql) => todoRepository.get(authorizedId(target, todoRule, "read"), db);
const renameAuthorized = (target: TodoProof<"write">, title: string, db: SqlExecutor) =>
  todoRepository.rename({ id: authorizedId(target, todoRule, "write"), title }, db);
const setCompletedAuthorized = (target: TodoProof<"write">, completed: boolean, db: SqlExecutor) =>
  todoRepository.setCompleted({ id: authorizedId(target, todoRule, "write"), completed }, db);

type Transition = { todo: Todo; changed: boolean };

/**
 * Locks the todo, requires write in the same transaction and lets `change`
 * write through the proof. A real change publishes its live update in that
 * transaction; it is woken after the commit.
 */
const writeTodo = async (
  input: { id: string; expectedUpdatedAt: string; ctx: TodoContext },
  change: (before: Todo, target: TodoProof<"write">, tx: SqlExecutor) => Promise<Result<Transition>>,
): Promise<Result<Transition>> => {
  const transition = await sql.begin(async (tx): Promise<Result<Transition>> => {
    if (!(await todoRepository.lock(input.id, tx))) return fail(err.notFound("Todo"));
    const allowed = await transactionPermissions(input.ctx, tx).require(todoRule, input.id, "write");
    if (!allowed.ok) return allowed;
    const before = await readAuthorized(allowed.data, tx);
    if (!before) return fail(err.notFound("Todo"));
    if (before.updatedAt !== input.expectedUpdatedAt) return changedSinceReview();
    const result = await change(before, allowed.data, tx);
    if (result.ok && result.data.changed) await publishTodoChange(tx, input.id);
    return result;
  });
  if (transition.ok && transition.data.changed) wakeTodoLive();
  return transition;
};

const actorUserId = (ctx: TodoContext): string | null => {
  const { actor } = ctx.authority;
  return actor.kind === "user" ? actor.user.id : (actor.delegatedUser?.id ?? null);
};

export const create = async (input: { data: CreateTodo; userId: string }): Promise<Result<Todo>> => {
  try {
    const todo = await sql.begin(async (tx) => {
      const created = await todoRepository.create({ title: input.data.title, createdBy: input.userId }, tx);
      const access = await createAccess({ principal: { type: "user", userId: input.userId }, permission: "admin" }, tx);
      if (!access.ok) throw new Error(access.error.message);
      await tx`
        INSERT INTO todos.todo_access (todo_id, access_id)
        VALUES (${created.id}::uuid, ${access.data.id}::uuid)
      `;
      // A new key: the creator's open collections pick it up.
      await publishTodoChange(tx, created.id, { access: true });
      return created;
    });
    wakeTodoLive();
    return ok(todo);
  } catch (error) {
    log.error("Could not create todo", { error: error instanceof Error ? error.message : "Unknown error" });
    return fail(err.internal("Todo could not be created"));
  }
};

/** A list has no single resource: its access predicate, binding and limit run in SQL; the ceiling lowers each row. */
export const list = async (input: TodoListQuery & { ctx: TodoContext }): Promise<Result<TodoListResponse>> => {
  const scope = requestCollectionScope(input.ctx);
  if (!scope.ok) return scope;
  try {
    const { ctx: _ctx, ...query } = input;
    const snapshot = await todoRepository.list({ ...query, accessSubject: scope.data.accessSubject, boundTodoId: scope.data.boundTodoId });
    return ok({
      ...snapshot,
      items: snapshot.items.map((todo) => ({
        ...todo,
        permission: lowerPermission(todo.permission, scope.data.ceiling) as VisibleTodo["permission"],
      })),
    });
  } catch (error) {
    log.error("Could not list todos", { error: error instanceof Error ? error.message : "Unknown error" });
    return fail(err.internal("Todos could not be loaded"));
  }
};

export const read = async (input: { id: string; ctx: TodoContext }): Promise<Result<VisibleTodo>> => {
  try {
    const allowed = await input.ctx.permissions.require(todoRule, input.id, "read");
    if (!allowed.ok) return allowed;
    const todo = await readAuthorized(allowed.data);
    if (!todo) return fail(err.notFound("Todo"));
    // Presentation only; the proof above admitted the read.
    const permission = (await input.ctx.permissions.level(todoRule, input.id)) as Exclude<PermissionLevel, "none">;
    return ok({ ...todo, permission });
  } catch (error) {
    log.error("Could not read todo", { todoId: input.id, error: error instanceof Error ? error.message : "Unknown error" });
    return fail(err.internal("Todo could not be read"));
  }
};

export const rename = async (input: { id: string; title: string; expectedUpdatedAt: string; ctx: TodoContext }): Promise<Result<Todo>> => {
  try {
    const transition = await writeTodo(input, async (before, target, tx) => {
      if (before.title === input.title) return ok({ todo: before, changed: false });
      const todo = await renameAuthorized(target, input.title, tx);
      return todo ? ok({ todo, changed: true }) : fail(err.notFound("Todo"));
    });
    return transition.ok ? ok(transition.data.todo) : transition;
  } catch (error) {
    log.error("Could not rename todo", { todoId: input.id, error: error instanceof Error ? error.message : "Unknown error" });
    return fail(err.internal("Todo could not be updated"));
  }
};

export const setCompleted = async (input: {
  id: string;
  completed: boolean;
  expectedUpdatedAt: string;
  locale: string;
  ctx: TodoContext;
}): Promise<Result<Todo>> => {
  try {
    const transition = await writeTodo(input, async (before, target, tx) => {
      if (before.completed === input.completed) return ok({ todo: before, changed: false });
      const todo = await setCompletedAuthorized(target, input.completed, tx);
      return todo ? ok({ todo, changed: true }) : fail(err.notFound("Todo"));
    });
    if (!transition.ok) return transition;

    // Effects follow the commit; a failed notification never undoes the change.
    const { todo, changed } = transition.data;
    const senderId = actorUserId(input.ctx);
    if (changed && input.completed && senderId !== todo.createdBy) {
      try {
        const enabled = await app.settings.get("todos.completion_notifications_enabled");
        if (enabled) {
          await notifications.send(app.notifications.todoCompleted, {
            recipient: { userId: todo.createdBy },
            data: { todoId: todo.id, title: todo.title },
            idempotencyKey: `todo-completed:${todo.id}:${todo.updatedAt}`,
            locale: input.locale,
            ...(senderId ? { sentBy: senderId } : {}),
          });
        }
      } catch (error) {
        log.error("Todo completion notification failed", {
          todoId: todo.id,
          error: error instanceof Error ? error.message : "Unknown error",
        });
      }
    }
    return ok(todo);
  } catch (error) {
    log.error("Could not update todo", { todoId: input.id, error: error instanceof Error ? error.message : "Unknown error" });
    return fail(err.internal("Todo could not be updated"));
  }
};

export const todosService = { create, list, read, rename, setCompleted };
