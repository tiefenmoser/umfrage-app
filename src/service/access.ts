import { sql } from "@k2b/cloud";
import {
  AccessMutationBusyError,
  authorizedId,
  createAccess,
  deleteAccess,
  ensureManagerRemains,
  err,
  fail,
  getAccess,
  lockAccessMutationAuthority,
  ok,
  resolveDisplayNames,
  updateAccess,
  type AccessEntry,
  type PermissionLevel,
  type Principal,
  type RequestActor,
  type ResourceAccessAdapter,
  type Result,
} from "@k2b/cloud/server";
import { audit, logger, type AuditActor } from "@k2b/cloud/services";
import { todoRepository } from "../data/todos";
import { transactionPermissions, type SqlExecutor, type TodoContext } from "./context";
import { publishTodoChange, wakeTodoLive } from "./live";
import { todoRule, type TodoProof } from "./rules";

const log = logger("todos:access");

type ServiceAccountKind = NonNullable<AccessEntry["serviceAccountKind"]>;

const auditActor = (actor: RequestActor): AuditActor | null => {
  const user = actor.kind === "user" ? actor.user : actor.delegatedUser;
  return user ? { userId: user.id, uid: user.uid, provider: user.provider, roles: user.roles } : null;
};

/** Junction rows read on `db`; a grant change reads them in its own transaction. */
const readTodoAccess = async (todoId: string, db: SqlExecutor): Promise<AccessEntry[]> => {
  const rows = await db<{ access_id: string }[]>`
    SELECT access_id FROM todos.todo_access
    WHERE todo_id = ${todoId}::uuid
    ORDER BY access_id
  `;
  const entries = await Promise.all(rows.map((row) => getAccess({ id: row.access_id }, db)));
  return entries.filter((entry): entry is AccessEntry => entry !== null);
};

/** Entries with the service-account kind that decides whether an `admin` entry manages the todo. */
const readManagerCandidates = async (todoId: string, db: SqlExecutor): Promise<AccessEntry[]> => {
  const [entries, kinds] = await Promise.all([
    readTodoAccess(todoId, db),
    db<{ id: string; kind: ServiceAccountKind }[]>`
      SELECT a.id, account.kind
      FROM todos.todo_access ta
      JOIN auth.access a ON a.id = ta.access_id
      JOIN auth.service_accounts account ON account.id = a.service_account_id
      WHERE ta.todo_id = ${todoId}::uuid
    `,
  ]);
  const kindById = new Map(kinds.map((row) => [row.id, row.kind]));
  return entries.map((entry) => {
    const kind = kindById.get(entry.id);
    return kind ? { ...entry, serviceAccountKind: kind } : entry;
  });
};

const linkTodoAccess = async (todoId: string, accessId: string, db: SqlExecutor): Promise<Result<void>> => {
  const result = await db`
    INSERT INTO todos.todo_access (todo_id, access_id)
    VALUES (${todoId}::uuid, ${accessId}::uuid)
    ON CONFLICT DO NOTHING
  `;
  return result.count > 0 ? ok() : fail(err.conflict("Todo access already exists"));
};

const unlinkTodoAccess = async (todoId: string, accessId: string, db: SqlExecutor): Promise<Result<void>> => {
  const result = await db`
    DELETE FROM todos.todo_access
    WHERE todo_id = ${todoId}::uuid AND access_id = ${accessId}::uuid
  `;
  return result.count > 0 ? ok() : fail(err.notFound("Todo access"));
};

export const todoAccess: ResourceAccessAdapter = {
  list: async (todoId) => resolveDisplayNames(await readTodoAccess(todoId, sql)),
  add: (todoId, accessId) => linkTodoAccess(todoId, accessId, sql),
  remove: (todoId, accessId) => unlinkTodoAccess(todoId, accessId, sql),
  count: async (todoId) => {
    const [row] = await sql<{ count: number }[]>`
      SELECT COUNT(*)::int AS count FROM todos.todo_access
      WHERE todo_id = ${todoId}::uuid
    `;
    return row?.count ?? 0;
  },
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

type AccessInput = { todoId: string; ctx: TodoContext; requestId?: string | null; locale?: string | null };

/**
 * One grant change: lock the caller's authority, then the todo, require admin
 * in the same transaction, change the grants through the admin proof and
 * announce the access change to open pages. Every attempt is audited.
 */
const mutateAccess = async <T>(
  input: AccessInput & { action: "grant" | "update" | "revoke"; lock: { principal?: Principal; accessId?: string } },
  mutation: (target: TodoProof<"admin">, tx: SqlExecutor) => Promise<Result<T>>,
): Promise<Result<T>> => {
  const { actor, accessSubject } = input.ctx.authority;
  const params = {
    action: `todos.todo.permission.${input.action}`,
    actor: auditActor(actor),
    metadata: {
      actorKind: actor.kind,
      ...(actor.kind === "service_account" ? { serviceAccountId: actor.serviceAccount.id } : {}),
      ...(actor.delegation ? { delegation: actor.delegation } : {}),
    },
    target: { type: "todo", id: input.todoId },
    requestId: input.requestId,
  };
  try {
    const result = await sql.begin(async (tx) => {
      const record = (result: Result<T>) => audit.recordResult({ ...params, result, db: tx });
      if (!(await lockAccessMutationAuthority({ subject: accessSubject, ...input.lock }, tx))) {
        return record(fail(err.forbidden("Access denied")));
      }
      if (!(await todoRepository.lock(input.todoId, tx))) return record(fail(err.notFound("Todo")));
      const allowed = await transactionPermissions(input.ctx, tx).require(todoRule, input.todoId, "admin");
      if (!allowed.ok) return record(fail(allowed.error));
      const outcome = await mutation(allowed.data, tx);
      if (outcome.ok) await publishTodoChange(tx, input.todoId, { access: true });
      return record(outcome);
    });
    if (result.ok) wakeTodoLive();
    return result;
  } catch (error) {
    if (error instanceof AccessMutationBusyError) return fail({ code: "CONFLICT", message: error.message, status: 409 });
    log.error("Todo access mutation failed", {
      todoId: input.todoId,
      action: input.action,
      error: error instanceof Error ? error.message : String(error),
    });
    return fail(err.internal("Todo access could not be updated"));
  }
};

export const list = async (input: AccessInput): Promise<Result<AccessEntry[]>> => {
  try {
    const allowed = await input.ctx.permissions.require(todoRule, input.todoId, "read");
    if (!allowed.ok) return allowed;
    return ok(await resolveDisplayNames(await readTodoAccess(authorizedId(allowed.data, todoRule, "read"), sql)));
  } catch (error) {
    log.error("Todo access could not be read", {
      todoId: input.todoId,
      error: error instanceof Error ? error.message : String(error),
    });
    return fail(err.internal("Todo access could not be read"));
  }
};

export const grant = async (input: AccessInput & { principal: Principal; permission: PermissionLevel }): Promise<Result<AccessEntry>> => {
  const created = await mutateAccess(
    { ...input, action: "grant", lock: { principal: input.principal } },
    async (target, tx): Promise<Result<AccessEntry>> => {
      const todoId = authorizedId(target, todoRule, "admin");
      const current = await readTodoAccess(todoId, tx);
      if (current.some((entry) => samePrincipal(entry.principal, input.principal))) {
        return fail(err.conflict("Principal already has access"));
      }
      const access = await createAccess({ principal: input.principal, permission: input.permission }, tx);
      if (!access.ok) return access;
      const linked = await linkTodoAccess(todoId, access.data.id, tx);
      if (!linked.ok) {
        await deleteAccess({ id: access.data.id }, tx);
        return linked;
      }
      const entry = await getAccess({ id: access.data.id }, tx);
      return entry ? ok(entry) : fail(err.internal("Created access entry could not be read"));
    },
  );
  if (!created.ok) return created;
  // Display names come from the directory, after the commit.
  const [resolved] = await resolveDisplayNames([created.data]);
  return ok(resolved ?? created.data);
};

export const update = (input: AccessInput & { accessId: string; permission: PermissionLevel }): Promise<Result<void>> =>
  mutateAccess({ ...input, action: "update", lock: { accessId: input.accessId } }, async (target, tx) => {
    const before = await readManagerCandidates(authorizedId(target, todoRule, "admin"), tx);
    if (!before.some((entry) => entry.id === input.accessId)) return fail(err.notFound("Todo access"));
    const after = before.map((entry) => (entry.id === input.accessId ? { ...entry, permission: input.permission } : entry));
    const guarded = ensureManagerRemains({ before, after, locale: input.locale });
    if (!guarded.ok) return guarded;
    return updateAccess({ id: input.accessId, permission: input.permission }, tx);
  });

export const revoke = (input: AccessInput & { accessId: string }): Promise<Result<void>> =>
  mutateAccess({ ...input, action: "revoke", lock: { accessId: input.accessId } }, async (target, tx) => {
    const before = await readManagerCandidates(authorizedId(target, todoRule, "admin"), tx);
    if (!before.some((entry) => entry.id === input.accessId)) return fail(err.notFound("Todo access"));
    const after = before.filter((entry) => entry.id !== input.accessId);
    const guarded = ensureManagerRemains({ before, after, locale: input.locale });
    if (!guarded.ok) return guarded;
    return deleteAccess({ id: input.accessId }, tx);
  });

export const todoAccessService = { list, grant, update, revoke };
