import { sql } from "bun";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import {
  createAccess,
  deleteAccess,
  getAccess,
  getEffectivePermission,
  hasPermission,
  resolveDisplayNames,
  type AccessEntry,
  type AccessSubject,
  type PermissionLevel,
  type Principal,
  type RequestActor,
  type ResourceAccessAdapter,
  updateAccess,
} from "@k2b/cloud/server";
import { audit, logger, type AuditActor } from "@k2b/cloud/services";
import { todoRepository, type SqlClient } from "../data/todos";
import { publishTodoChanged } from "./events";

const log = logger("todos:access");

const auditActor = (actor: RequestActor): AuditActor | null => {
  const user = actor.kind === "user" ? actor.user : actor.delegatedUser;
  return user ? { userId: user.id, uid: user.uid, provider: user.provider, roles: user.roles } : null;
};

const scopePermission = (scopes: readonly string[]): PermissionLevel => {
  if (scopes.includes("admin")) return "admin";
  if (scopes.includes("write")) return "write";
  if (scopes.includes("read")) return "read";
  return "none";
};

const rank: Record<PermissionLevel, number> = { none: 0, read: 1, write: 2, admin: 3 };

const listTodoAccess = async (todoId: string, db: SqlClient = sql): Promise<AccessEntry[]> => {
  const rows = await db<{ access_id: string }[]>`
    SELECT access_id FROM todos.todo_access
    WHERE todo_id = ${todoId}::uuid
    ORDER BY access_id
  `;
  const entries = (await Promise.all(rows.map((row) => getAccess({ id: row.access_id }, db)))).filter(
    (entry): entry is AccessEntry => entry !== null,
  );
  return resolveDisplayNames(entries);
};

const addTodoAccess = async (todoId: string, accessId: string, db: SqlClient = sql): Promise<Result<void>> => {
  const result = await db`
    INSERT INTO todos.todo_access (todo_id, access_id)
    VALUES (${todoId}::uuid, ${accessId}::uuid)
    ON CONFLICT DO NOTHING
  `;
  return result.count > 0 ? ok() : fail(err.conflict("Todo access"));
};

const removeTodoAccess = async (todoId: string, accessId: string, db: SqlClient = sql): Promise<Result<void>> => {
  const result = await db`
    DELETE FROM todos.todo_access
    WHERE todo_id = ${todoId}::uuid AND access_id = ${accessId}::uuid
  `;
  return result.count > 0 ? ok() : fail(err.notFound("Todo access"));
};

export const todoAccess: ResourceAccessAdapter = {
  list: (todoId) => listTodoAccess(todoId),
  add: (todoId, accessId) => addTodoAccess(todoId, accessId),
  remove: (todoId, accessId) => removeTodoAccess(todoId, accessId),
  count: async (todoId) => {
    const [row] = await sql<{ count: number }[]>`
      SELECT COUNT(*)::int AS count FROM todos.todo_access
      WHERE todo_id = ${todoId}::uuid
    `;
    return row?.count ?? 0;
  },
};

export const requireTodoPermission = async (input: {
  todoId: string;
  required: PermissionLevel;
  actor: RequestActor;
  accessSubject: AccessSubject;
}): Promise<Result<PermissionLevel>> => {
  const resourceActor = input.actor.kind === "service_account" && input.actor.delegatedUser === null ? input.actor : null;
  if (
    resourceActor &&
    (resourceActor.serviceAccount.kind !== "resource_bound" ||
      resourceActor.serviceAccount.appId !== "todos" ||
      resourceActor.serviceAccount.resourceType !== "todo" ||
      resourceActor.serviceAccount.resourceId !== input.todoId)
  ) {
    return fail(err.forbidden("Access denied"));
  }

  const granted = await getEffectivePermission({
    accessIds: (await listTodoAccess(input.todoId)).map((entry) => entry.id),
    subject: input.accessSubject,
  });
  const effective = resourceActor
    ? rank[granted] <= rank[scopePermission(resourceActor.scopes)]
      ? granted
      : scopePermission(resourceActor.scopes)
    : granted;
  return hasPermission(effective, input.required) ? ok(effective) : fail(err.forbidden("Access denied"));
};

type AccessContext = {
  todoId: string;
  actor: RequestActor;
  accessSubject: AccessSubject;
  requestId?: string | null;
};

const samePrincipal = (left: Principal, right: Principal): boolean => {
  if (left.type !== right.type) return false;
  if (left.type === "user" && right.type === "user") return left.userId === right.userId;
  if (left.type === "group" && right.type === "group") return left.groupId === right.groupId;
  if (left.type === "service_account" && right.type === "service_account") {
    return left.serviceAccountId === right.serviceAccountId;
  }
  return left.type === "authenticated" || left.type === "public";
};

const mutateAccess = async <T>(
  context: AccessContext,
  action: "grant" | "update" | "revoke",
  mutation: (db: SqlClient) => Promise<Result<T>>,
): Promise<Result<T>> => {
  try {
    const result = await sql.begin(async (tx) => {
      const todo = await todoRepository.get(context.todoId, tx, true);
      const params = {
        action: `todos.todo.permission.${action}`,
        actor: auditActor(context.actor),
        metadata: {
          actorKind: context.actor.kind,
          ...(context.actor.kind === "service_account" ? { serviceAccountId: context.actor.serviceAccount.id } : {}),
          ...(context.actor.delegation ? { delegation: context.actor.delegation } : {}),
        },
        target: { type: "todo", id: context.todoId },
        requestId: context.requestId,
      };
      if (!todo) return audit.recordResult({ ...params, result: fail(err.notFound("Todo")), db: tx });

      const permission = await requireTodoPermission({ ...context, required: "admin" });
      if (!permission.ok) return audit.recordResult({ ...params, result: fail(permission.error), db: tx });
      return audit.recordResult({ ...params, result: await mutation(tx), db: tx });
    });
    if (result.ok) await publishTodoChanged();
    return result;
  } catch (error) {
    log.error("Todo access mutation failed", {
      todoId: context.todoId,
      action,
      error: error instanceof Error ? error.message : String(error),
    });
    return fail(err.internal("Todo access could not be updated"));
  }
};

export const todoAccessService = {
  list: async (input: AccessContext): Promise<Result<AccessEntry[]>> => {
    try {
      const permission = await requireTodoPermission({ ...input, required: "read" });
      if (!permission.ok) return permission;
      return ok(await listTodoAccess(input.todoId));
    } catch (error) {
      log.error("Todo access could not be read", {
        todoId: input.todoId,
        error: error instanceof Error ? error.message : String(error),
      });
      return fail(err.internal("Todo access could not be read"));
    }
  },

  grant: (input: AccessContext & { principal: Principal; permission: PermissionLevel }): Promise<Result<AccessEntry>> =>
    mutateAccess(input, "grant", async (db) => {
      const current = await listTodoAccess(input.todoId, db);
      if (current.some((entry) => samePrincipal(entry.principal, input.principal))) {
        return fail(err.conflict("Principal already has access"));
      }
      const created = await createAccess({ principal: input.principal, permission: input.permission }, db);
      if (!created.ok) return created;
      const linked = await addTodoAccess(input.todoId, created.data.id, db);
      if (!linked.ok) {
        await deleteAccess({ id: created.data.id }, db);
        return linked;
      }
      const entry = await getAccess({ id: created.data.id }, db);
      if (!entry) return fail(err.internal("Created access entry could not be read"));
      const [resolved] = await resolveDisplayNames([entry]);
      return resolved ? ok(resolved) : fail(err.internal("Created access entry could not be resolved"));
    }),

  update: (input: AccessContext & { accessId: string; permission: PermissionLevel }): Promise<Result<void>> =>
    mutateAccess(input, "update", async (db) => {
      const entries = await listTodoAccess(input.todoId, db);
      const target = entries.find((entry) => entry.id === input.accessId);
      if (!target) return fail(err.notFound("Todo access"));
      const adminCount = entries.filter((entry) => entry.permission === "admin").length;
      if (target.permission === "admin" && input.permission !== "admin" && adminCount <= 1) {
        return fail({ code: "CONFLICT", message: "At least one todo administrator must remain", status: 409 });
      }
      return updateAccess({ id: input.accessId, permission: input.permission }, db);
    }),

  revoke: (input: AccessContext & { accessId: string }): Promise<Result<void>> =>
    mutateAccess(input, "revoke", async (db) => {
      const entries = await listTodoAccess(input.todoId, db);
      const target = entries.find((entry) => entry.id === input.accessId);
      if (!target) return fail(err.notFound("Todo access"));
      const adminCount = entries.filter((entry) => entry.permission === "admin").length;
      if (target.permission === "admin" && adminCount <= 1) {
        return fail({ code: "CONFLICT", message: "At least one todo administrator must remain", status: 409 });
      }
      return deleteAccess({ id: input.accessId }, db);
    }),
};
