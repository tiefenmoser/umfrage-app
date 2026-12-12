import { sql } from "bun";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import {
  createAccess,
  type AccessSubject,
  type PermissionLevel,
  type RequestActor,
} from "@k2b/cloud/server";
import { logger, notifications } from "@k2b/cloud/services";
import { app } from "../config";
import type { CreateTodo, Todo, TodoListQuery, TodoListResponse } from "../contracts";
import { todoRepository } from "../data/todos";
import { requireTodoPermission } from "./access";
import { publishTodoChanged } from "./events";

const log = logger("todos");

const scopePermission = (scopes: readonly string[]): PermissionLevel => {
  if (scopes.includes("admin")) return "admin";
  if (scopes.includes("write")) return "write";
  if (scopes.includes("read")) return "read";
  return "none";
};

const rank: Record<PermissionLevel, number> = { none: 0, read: 1, write: 2, admin: 3 };
const lowerPermission = (permission: PermissionLevel, cap: PermissionLevel): PermissionLevel =>
  rank[permission] <= rank[cap] ? permission : cap;

const collectionBinding = (actor: RequestActor): Result<{ todoId: string | null; permissionCap: PermissionLevel | null }> => {
  const resourceActor = actor.kind === "service_account" && actor.delegatedUser === null ? actor : null;
  if (!resourceActor) return ok({ todoId: null, permissionCap: null });
  if (
    resourceActor.serviceAccount.kind !== "resource_bound" ||
    resourceActor.serviceAccount.appId !== "todos" ||
    resourceActor.serviceAccount.resourceType !== "todo" ||
    !resourceActor.serviceAccount.resourceId
  ) {
    return fail(err.forbidden("Access denied"));
  }
  const permissionCap = scopePermission(resourceActor.scopes);
  if (permissionCap === "none") return fail(err.forbidden("Access denied"));
  return ok({ todoId: resourceActor.serviceAccount.resourceId, permissionCap });
};

export const todosService = {
  create: async (input: { data: CreateTodo; userId: string }): Promise<Result<Todo>> => {
    try {
      const todo = await sql.begin(async (tx) => {
        const created = await todoRepository.create({ title: input.data.title, createdBy: input.userId }, tx);
        const access = await createAccess({ principal: { type: "user", userId: input.userId }, permission: "admin" }, tx);
        if (!access.ok) throw new Error(access.error.message);
        await tx`
          INSERT INTO todos.todo_access (todo_id, access_id)
          VALUES (${created.id}::uuid, ${access.data.id}::uuid)
        `;
        return created;
      });
      await publishTodoChanged();
      return ok(todo);
    } catch (error) {
      log.error("Could not create todo", { error: error instanceof Error ? error.message : "Unknown error" });
      return fail(err.internal("Todo could not be created"));
    }
  },

  list: async (
    input: TodoListQuery & { actor: RequestActor; accessSubject: AccessSubject },
  ): Promise<Result<TodoListResponse>> => {
    try {
      const binding = collectionBinding(input.actor);
      if (!binding.ok) return binding;
      const snapshot = await todoRepository.list({
        ...input,
        boundTodoId: binding.data.todoId,
      });
      if (binding.data.permissionCap) {
        snapshot.items = snapshot.items.map((todo) => ({
          ...todo,
          permission: lowerPermission(todo.permission, binding.data.permissionCap!) as typeof todo.permission,
        }));
      }
      return ok(snapshot);
    } catch (error) {
      log.error("Could not list todos", { error: error instanceof Error ? error.message : "Unknown error" });
      return fail(err.internal("Todos could not be loaded"));
    }
  },

  read: async (input: {
    id: string;
    actor: RequestActor;
    accessSubject: AccessSubject;
  }): Promise<Result<import("../contracts").VisibleTodo>> => {
    const permission = await requireTodoPermission({ ...input, todoId: input.id, required: "read" });
    if (!permission.ok) return permission;
    const todo = await todoRepository.get(input.id);
    return todo ? ok({ ...todo, permission: permission.data as Exclude<PermissionLevel, "none"> }) : fail(err.notFound("Todo"));
  },

  rename: async (input: {
    id: string;
    title: string;
    expectedUpdatedAt: string;
    actor: RequestActor;
    accessSubject: AccessSubject;
  }): Promise<Result<Todo>> => {
    try {
      const transition = await sql.begin(async (tx) => {
        const before = await todoRepository.get(input.id, tx, true);
        if (!before) return fail(err.notFound("Todo"));
        const permission = await requireTodoPermission({ ...input, todoId: input.id, required: "write" });
        if (!permission.ok) return permission;
        if (before.updatedAt !== input.expectedUpdatedAt) {
          return fail({ code: "CONFLICT", message: "Todo changed since it was reviewed", status: 409 });
        }
        if (before.title === input.title) return ok({ todo: before, changed: false });
        const todo = await todoRepository.rename(input, tx);
        return todo ? ok({ todo, changed: true }) : fail(err.notFound("Todo"));
      });
      if (!transition.ok) return transition;
      if (transition.data.changed) await publishTodoChanged();
      return ok(transition.data.todo);
    } catch (error) {
      log.error("Could not rename todo", { todoId: input.id, error: error instanceof Error ? error.message : "Unknown error" });
      return fail(err.internal("Todo could not be updated"));
    }
  },

  setCompleted: async (input: {
    id: string;
    completed: boolean;
    expectedUpdatedAt: string;
    locale: string;
    actor: RequestActor;
    accessSubject: AccessSubject;
  }): Promise<Result<Todo>> => {
    try {
      const transition = await sql.begin(async (tx) => {
        const before = await todoRepository.get(input.id, tx, true);
        if (!before) return fail(err.notFound("Todo"));
        const permission = await requireTodoPermission({ ...input, todoId: input.id, required: "write" });
        if (!permission.ok) return permission;
        if (before.updatedAt !== input.expectedUpdatedAt) {
          return fail({ code: "CONFLICT", message: "Todo changed since it was reviewed", status: 409 });
        }
        if (before.completed === input.completed) return ok({ todo: before, changed: false });
        const todo = await todoRepository.setCompleted({ id: input.id, completed: input.completed }, tx);
        return todo ? ok({ todo, changed: true }) : fail(err.notFound("Todo"));
      });
      if (!transition.ok) return transition;

      const { todo, changed } = transition.data;
      if (changed) await publishTodoChanged();

      const actorUserId = input.actor.kind === "user" ? input.actor.user.id : input.actor.delegatedUser?.id ?? null;
      if (changed && input.completed && actorUserId !== todo.createdBy) {
        try {
          const enabled = await app.settings.get("todos.completion_notifications_enabled");
          if (enabled) {
            await notifications.send(app.notifications.todoCompleted, {
              recipient: { userId: todo.createdBy },
              data: { todoId: todo.id, title: todo.title },
              idempotencyKey: `todo-completed:${todo.id}:${todo.updatedAt}`,
              locale: input.locale,
              ...(actorUserId ? { sentBy: actorUserId } : {}),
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
      log.error("Could not update todo", {
        todoId: input.id,
        error: error instanceof Error ? error.message : "Unknown error",
      });
      return fail(err.internal("Todo could not be updated"));
    }
  },
};
