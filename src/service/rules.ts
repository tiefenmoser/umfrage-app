import { sql } from "@k2b/cloud";
import { grantRule, type Authorized } from "@k2b/cloud/server";

/** Grants on one form. A resource-bound key counts only for the form it is bound to. */
export const formRule = grantRule({
  name: "forms.form",
  accessIds: (id) => sql`SELECT access_id FROM forms.form_access WHERE form_id = ${id}::uuid`,
  binding: ({ actor }, id) =>
    actor.kind === "service_account" &&
    actor.serviceAccount.kind === "resource_bound" &&
    actor.serviceAccount.appId === "forms" &&
    actor.serviceAccount.resourceType === "form" &&
    actor.serviceAccount.resourceId === id,
});

export type FormProof<L extends "read" | "write" | "admin"> = Authorized<typeof formRule, L>;
