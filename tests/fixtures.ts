import type { PermissionContext, RequestActor, RequestAuthority } from "@k2b/cloud/server";
import type { StoredForm } from "../src/data/forms";
import type { FormContext } from "../src/service/context";

export const FORM_ID = "4f752f48-332f-4c72-89de-e843e0459afb";
export const USER_ID = "11111111-1111-4111-8111-111111111111";
export const TOKEN = "A".repeat(43);

export const userActor = (id = USER_ID): RequestActor => ({
  kind: "user",
  user: {
    id,
    uid: "test",
    provider: "local",
    profile: "user",
    roles: [],
    givenname: "Test",
    sn: "User",
    displayName: "Test User",
    mail: null,
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  },
});

export const authorityOf = (actor: RequestActor): RequestAuthority =>
  ({
    actor,
    accessSubject:
      actor.kind === "user" ? { type: "user", userId: actor.user.id } : { type: "service_account", serviceAccountId: actor.serviceAccount.id },
    credentialKind: actor.kind === "user" ? "session" : "api_key",
    scopes: actor.kind === "user" ? [] : actor.scopes,
  }) as RequestAuthority;

export type Decision = "read" | "write" | "admin" | "none";

/**
 * A stand-in for a permission context: `require` answers with `decision`. Tests that
 * use it also replace `authorizedId`, because only Cloud's real contexts issue proofs.
 */
export const fakePermissions = (decision: Decision) => {
  const rank = { none: 0, read: 1, write: 2, admin: 3 } as const;
  const calls: { id: string; minimum: string }[] = [];
  const permissions = {
    require: async (_rule: unknown, id: string, minimum: "read" | "write" | "admin") => {
      calls.push({ id, minimum });
      return rank[decision] >= rank[minimum]
        ? { ok: true as const, data: { id, minimum } }
        : { ok: false as const, error: { code: "FORBIDDEN", message: "Access denied", status: 403 as const } };
    },
    requireMany: async () => {
      throw new Error("not used");
    },
    facts: async () => undefined,
    factsMany: async () => new Map(),
    level: async () => decision,
  } as unknown as PermissionContext;
  return { permissions, calls };
};

export const formContext = (permissions: PermissionContext, actor: RequestActor = userActor()): FormContext => ({
  authority: authorityOf(actor),
  permissions,
});

export const storedForm = (overrides: Partial<StoredForm> = {}): StoredForm =>
  ({
    id: FORM_ID,
    kind: "survey",
    title: "Team survey",
    description: "",
    status: "open",
    responseMode: "anonymous",
    dueAt: new Date(Date.now() + 86_400_000).toISOString(),
    closedAt: null,
    publishedVersion: 1,
    responseCount: 0,
    createdBy: USER_ID,
    createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: "2026-12-01T08:00:00.000Z",
    draft: { schemaVersion: 1, kind: "survey", questions: [] },
    locale: "en",
    ...overrides,
  }) as StoredForm;

export const publishedDefinition = {
  schemaVersion: 1,
  kind: "survey",
  questions: [
    { id: "name", type: "short_text", title: "Name", description: "", required: true, config: { maxLength: 50 } },
    {
      id: "pick",
      type: "single_choice",
      title: "Pick",
      description: "",
      required: false,
      config: {
        options: [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
        ],
      },
    },
  ],
};
