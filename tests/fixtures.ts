import type { PermissionContext, RequestActor, RequestAuthority } from "@k2b/cloud/server";
import type { TodoContext } from "../src/service/context";

type ServiceAccount = Extract<RequestActor, { kind: "service_account" }>["serviceAccount"];

export const TODO_ID = "4f752f48-332f-4c72-89de-e843e0459afb";
export const USER_ID = "11111111-1111-4111-8111-111111111111";

export const userActor = (id = USER_ID): RequestActor => ({
  kind: "user",
  user: {
    id, uid: "test", provider: "local", profile: "user", roles: [],
    givenname: "Test", sn: "User", displayName: "Test User", mail: null, avatarHash: null,
    ipa: null, accountExpires: null, lastLoginLocal: null,
    memberofGroup: [], memberofGroupIds: [], manages: [], managesGroupIds: [],
  },
});

export const serviceActor = (account: Partial<ServiceAccount> & Pick<ServiceAccount, "kind">, scopes: string[]): RequestActor => ({
  kind: "service_account",
  serviceAccount: {
    id: "22222222-2222-4222-8222-222222222222", name: "Key", status: "active", delegatedUserId: null,
    appId: null, resourceType: null, resourceId: null, createdBy: USER_ID, createdAt: "2026-09-08T16:00:00.000Z",
    ...account,
  },
  delegatedUser: null,
  scopes,
  credentialId: "33333333-3333-4333-8333-333333333333",
});

export const authorityOf = (actor: RequestActor): RequestAuthority => ({
  actor,
  accessSubject: actor.kind === "user"
    ? { type: "user", userId: actor.user.id }
    : { type: "service_account", serviceAccountId: actor.serviceAccount.id },
  credentialKind: actor.kind === "user" ? "session" : "api_key",
  scopes: actor.kind === "user" ? [] : actor.scopes,
});

/**
 * A stand-in for a permission context: `require` answers with `decision`. Tests that
 * use it also replace `authorizedId`, because only Cloud's real contexts issue proofs.
 */
export const fakePermissions = (decision: "read" | "write" | "admin" | "none") => {
  const rank = { none: 0, read: 1, write: 2, admin: 3 } as const;
  const calls: { id: string; minimum: string }[] = [];
  const permissions = {
    require: async (_rule: unknown, id: string, minimum: "read" | "write" | "admin") => {
      calls.push({ id, minimum });
      return rank[decision] >= rank[minimum]
        ? { ok: true as const, data: { id, minimum } }
        : { ok: false as const, error: { code: "FORBIDDEN", message: "Access denied", status: 403 as const } };
    },
    requireMany: async () => { throw new Error("not used"); },
    facts: async () => undefined,
    factsMany: async () => new Map(),
    level: async () => decision,
  } as unknown as PermissionContext;
  return { permissions, calls };
};

export const todoContext = (actor: RequestActor, permissions: PermissionContext): TodoContext => ({
  authority: authorityOf(actor),
  permissions,
});
