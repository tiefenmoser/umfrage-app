import { sql } from "@k2b/cloud";
import { grantRule, type Authorized } from "@k2b/cloud/server";

/** Grants on one todo. A resource-bound key counts only for the todo it is bound to. */
export const todoRule = grantRule({
  name: "todos.todo",
  accessIds: (id) => sql`SELECT access_id FROM todos.todo_access WHERE todo_id = ${id}::uuid`,
  binding: ({ actor }, id) =>
    actor.kind === "service_account" &&
    actor.serviceAccount.kind === "resource_bound" &&
    actor.serviceAccount.appId === "todos" &&
    actor.serviceAccount.resourceType === "todo" &&
    actor.serviceAccount.resourceId === id,
});

export type TodoProof<L extends "read" | "write" | "admin"> = Authorized<typeof todoRule, L>;
