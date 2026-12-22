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
  type RequestAuthority,
  type Result,
} from "@k2b/cloud/server";

/** Application-qualified credential scopes such as `forms:read` count next to the global ones. */
export const FORMS_SCOPE_APP = "forms";

export type SqlExecutor = typeof sql;

/**
 * One entry's authority and permission decisions: an API request, an SSR page or
 * a widget call. Never keep it beyond that entry.
 */
export type FormContext = Readonly<{
  authority: RequestAuthority;
  signal?: AbortSignal;
  permissions: PermissionContext;
}>;

/** Create once per entry, after route authentication. */
export const createFormContext = (authority: RequestAuthority, signal?: AbortSignal): FormContext => ({
  authority,
  signal,
  permissions: createPermissionContext(authority, { app: FORMS_SCOPE_APP, signal }),
});

/** A transaction checks with a fresh context on its own executor, so the check and the write share it. */
export const transactionPermissions = (ctx: FormContext, tx: SqlExecutor): PermissionContext =>
  createPermissionContext(ctx.authority, { db: tx, signal: ctx.signal, app: FORMS_SCOPE_APP });

const rank: Record<PermissionLevel, number> = { none: 0, read: 1, write: 2, admin: 3 };

export const lowerPermission = (permission: PermissionLevel, ceiling: PermissionLevel): PermissionLevel =>
  rank[permission] <= rank[ceiling] ? permission : ceiling;

export const atLeast = (permission: PermissionLevel, minimum: PermissionLevel): boolean => rank[permission] >= rank[minimum];

/**
 * What a list may cover: the subject whose grants count, the credential ceiling
 * and an exact resource binding. A resource-bound key sees only its own form.
 */
export type CollectionScope = { accessSubject: AccessSubject; ceiling: PermissionLevel; boundFormId: string | null };

export const requestCollectionScope = (ctx: FormContext): Result<CollectionScope> => {
  const ceiling = actorCredentialScopeCeiling(ctx.authority, FORMS_SCOPE_APP);
  if (ceiling === "none") return fail(err.forbidden("Access denied"));
  const { actor, accessSubject } = ctx.authority;
  if (actor.kind === "service_account" && actor.serviceAccount.kind === "resource_bound") {
    const account = actor.serviceAccount;
    if (account.appId !== "forms" || account.resourceType !== "form" || !account.resourceId) return fail(err.forbidden("Access denied"));
    return ok({ accessSubject, ceiling, boundFormId: account.resourceId });
  }
  return ok({ accessSubject, ceiling, boundFormId: null });
};

/** The user behind the request, also for a key that acts for a person; null for standalone accounts. */
export const actorUserId = (ctx: FormContext): string | null => {
  const { actor } = ctx.authority;
  return actor.kind === "user" ? actor.user.id : (actor.delegatedUser?.id ?? null);
};
