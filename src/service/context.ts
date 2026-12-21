import type { sql } from "@k2b/cloud";
import {
  actorCredentialScopeCeiling,
  createPermissionContext,
  err,
  fail,
  ok,
  type AccessSubject,
  type PermissionContext,
  type PermissionLevel,
  type RequestActor,
  type RequestAuthority,
  type Result,
} from "@k2b/cloud/server";

/** Application-qualified credential scopes such as `todos:read` count next to the global ones. */
export const TODOS_SCOPE_APP = "todos";

export type SqlExecutor = typeof sql;

/**
 * One entry's authority and permission decisions: an API request, an SSR page,
 * a capability call or a live check. Never keep it beyond that entry.
 */
export type TodoContext = Readonly<{
  authority: RequestAuthority;
  signal?: AbortSignal;
  permissions: PermissionContext;
}>;

/** Create once per entry, after route authentication. */
export const createTodoContext = (authority: RequestAuthority, signal?: AbortSignal): TodoContext => ({
  authority,
  signal,
  permissions: createPermissionContext(authority, { app: TODOS_SCOPE_APP, signal }),
});

/** Capability handlers create their own context and fail closed without an authority. */
export const capabilityTodoContext = (context: { authority?: RequestAuthority; signal: AbortSignal }): Result<TodoContext> =>
  context.authority ? ok(createTodoContext(context.authority, context.signal)) : fail(err.forbidden("Access denied"));

/** A transaction checks with a fresh context on its own executor, so the check and the write share it. */
export const transactionPermissions = (ctx: TodoContext, tx: SqlExecutor): PermissionContext =>
  createPermissionContext(ctx.authority, { db: tx, signal: ctx.signal, app: TODOS_SCOPE_APP });

export const lowerPermission = (permission: PermissionLevel, ceiling: PermissionLevel): PermissionLevel => {
  const rank: Record<PermissionLevel, number> = { none: 0, read: 1, write: 2, admin: 3 };
  return rank[permission] <= rank[ceiling] ? permission : ceiling;
};

/**
 * What a list or live collection may cover: the subject whose grants count, the
 * credential ceiling and an exact resource binding. A resource-bound key sees
 * only its own todo; people, standalone and agent accounts see what their grants cover.
 */
export type CollectionScope = { accessSubject: AccessSubject; ceiling: PermissionLevel; boundTodoId: string | null };

export const collectionScope = (input: {
  actor: RequestActor;
  accessSubject: AccessSubject;
  ceiling: PermissionLevel;
}): Result<CollectionScope> => {
  if (input.ceiling === "none") return fail(err.forbidden("Access denied"));
  const { actor } = input;
  if (actor.kind === "service_account" && actor.serviceAccount.kind === "resource_bound") {
    const account = actor.serviceAccount;
    if (account.appId !== "todos" || account.resourceType !== "todo" || !account.resourceId) {
      return fail(err.forbidden("Access denied"));
    }
    return ok({ accessSubject: input.accessSubject, ceiling: input.ceiling, boundTodoId: account.resourceId });
  }
  return ok({ accessSubject: input.accessSubject, ceiling: input.ceiling, boundTodoId: null });
};

export const requestCollectionScope = (ctx: TodoContext): Result<CollectionScope> =>
  collectionScope({
    actor: ctx.authority.actor,
    accessSubject: ctx.authority.accessSubject,
    ceiling: actorCredentialScopeCeiling(ctx.authority, TODOS_SCOPE_APP),
  });
