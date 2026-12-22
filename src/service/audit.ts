import type { AuditActor } from "@k2b/cloud/services";
import type { FormContext } from "./context";

/** Who acts, as every audit event of this app records it. A standalone service account has no user. */
export const auditIdentity = (ctx: FormContext): { actor: AuditActor | null; metadata: Record<string, unknown> } => {
  const { actor } = ctx.authority;
  const user = actor.kind === "user" ? actor.user : actor.delegatedUser;
  return {
    actor: user ? { userId: user.id, uid: user.uid, provider: user.provider, roles: user.roles } : null,
    metadata: {
      actorKind: actor.kind,
      ...(actor.kind === "service_account" ? { serviceAccountId: actor.serviceAccount.id } : {}),
      ...(actor.delegation ? { delegation: actor.delegation } : {}),
    },
  };
};
