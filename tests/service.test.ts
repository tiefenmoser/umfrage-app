import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { AccessEntry } from "@k2b/cloud/server";
import type { Todo } from "../src/contracts";
import { fakePermissions, serviceActor, TODO_ID, todoContext, USER_ID, userActor } from "./fixtures";

// The platform binds `sql` at app.start(); before that every access throws. Replace it with a
// stub that answers the junction reads and runs transactions on itself.
let accessRows: { access_id: string }[] = [];
let kindRows: { id: string; kind: string }[] = [];
const sql: unknown = Object.assign(
  (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    if (text.includes("auth.service_accounts")) return Promise.resolve(kindRows);
    if (text.includes("SELECT access_id FROM todos.todo_access")) return Promise.resolve(accessRows);
    return Promise.resolve([]);
  },
  { begin: async (run: (tx: unknown) => Promise<unknown>) => run(sql) },
);
const entries = new Map<string, AccessEntry>();
let authorityLocked = true;
const updateAccess = mock(async () => ({ ok: true as const, data: undefined }));
const deleteAccess = mock(async () => ({ ok: true as const, data: undefined }));
const realCloud = await import("@k2b/cloud");
const realServer = await import("@k2b/cloud/server");
const realServices = await import("@k2b/cloud/services");
mock.module("@k2b/cloud", () => ({ ...realCloud, sql }));
mock.module("@k2b/cloud/server", () => ({
  ...realServer,
  // Only Cloud's real contexts issue proofs; the fake ones hand out `{ id }`.
  authorizedId: (proof: { id: string }) => proof.id,
  lockAccessMutationAuthority: async () => authorityLocked,
  getAccess: async ({ id }: { id: string }) => entries.get(id) ?? null,
  resolveDisplayNames: async (list: AccessEntry[]) => list,
  updateAccess,
  deleteAccess,
}));
mock.module("@k2b/cloud/services", () => ({
  ...realServices,
  audit: { ...realServices.audit, recordResult: async ({ result }: { result: unknown }) => result },
}));
const { todoRepository } = await import("../src/data/todos");
const context = await import("../src/service/context");
const live = await import("../src/service/live");
const { todosService } = await import("../src/service/todos");
const { todoAccessService } = await import("../src/service/access");

const todo: Todo = {
  id: TODO_ID, title: "Original", completed: false, createdBy: USER_ID,
  createdAt: "2026-09-08T16:00:00.000Z", updatedAt: "2026-09-08T16:00:00.000Z",
};
const manager = (id: string, userId: string, permission: AccessEntry["permission"] = "admin"): AccessEntry =>
  ({ id, principal: { type: "user", userId }, permission, createdAt: "2026-09-08T16:00:00.000Z" }) as AccessEntry;

const restore: Array<() => void> = [];
afterEach(() => {
  for (const reset of restore.splice(0).reverse()) reset();
  entries.clear();
  accessRows = [];
  kindRows = [];
  authorityLocked = true;
  updateAccess.mockClear();
  deleteAccess.mockClear();
});

let events: string[] = [];
beforeEach(() => {
  events = [];
  const spies = [
    spyOn(todoRepository, "lock").mockImplementation(async () => { events.push("lock"); return true; }),
    spyOn(todoRepository, "get").mockResolvedValue(todo),
    spyOn(live, "publishTodoChange").mockImplementation(async (_tx, id, options) => { events.push(`publish:${id}${options?.access ? ":access" : ""}`); }),
    spyOn(live, "wakeTodoLive").mockImplementation(() => { events.push("wake"); }),
  ];
  restore.push(...spies.map((spy) => () => spy.mockRestore()));
});

/** The transaction checks with its own context; route it to a fake with this decision. */
const transactionDecision = (decision: "read" | "write" | "admin" | "none") => {
  const fake = fakePermissions(decision);
  const spy = spyOn(context, "transactionPermissions").mockImplementation(() => fake.permissions);
  restore.push(() => spy.mockRestore());
  return fake;
};

describe("todo writes", () => {
  const input = () => ({
    id: TODO_ID, title: "Revised", expectedUpdatedAt: todo.updatedAt,
    ctx: todoContext(userActor(), fakePermissions("none").permissions),
  });

  test("lock, require write in the transaction, write, publish in it and wake after the commit", async () => {
    const fake = transactionDecision("write");
    const rename = spyOn(todoRepository, "rename").mockImplementation(async () => {
      events.push("rename");
      return { ...todo, title: "Revised" };
    });
    restore.push(() => rename.mockRestore());
    expect((await todosService.rename(input())).ok).toBeTrue();
    expect(fake.calls).toEqual([{ id: TODO_ID, minimum: "write" }]);
    expect(events).toEqual(["lock", "rename", `publish:${TODO_ID}`, "wake"]);
  });

  test("a reader cannot rename and nothing is published", async () => {
    transactionDecision("read");
    const rename = spyOn(todoRepository, "rename");
    restore.push(() => rename.mockRestore());
    expect(await todosService.rename(input())).toMatchObject({ ok: false, error: { status: 403 } });
    expect(rename).not.toHaveBeenCalled();
    expect(events).toEqual(["lock"]);
  });

  test("stale drafts conflict and unchanged titles write nothing", async () => {
    transactionDecision("write");
    const rename = spyOn(todoRepository, "rename");
    restore.push(() => rename.mockRestore());
    expect(await todosService.rename({ ...input(), expectedUpdatedAt: "2026-09-08T15:00:00.000Z" })).toMatchObject({ ok: false, error: { status: 409 } });
    expect(await todosService.rename({ ...input(), title: todo.title })).toEqual({ ok: true, data: todo });
    expect(rename).not.toHaveBeenCalled();
    expect(events.filter((event) => event !== "lock")).toEqual([]);
  });

  test("a missing todo is not found before any check", async () => {
    const fake = transactionDecision("admin");
    const lock = spyOn(todoRepository, "lock").mockResolvedValue(false);
    restore.push(() => lock.mockRestore());
    expect(await todosService.setCompleted({ ...input(), completed: true, locale: "en" })).toMatchObject({ ok: false, error: { status: 404 } });
    expect(fake.calls).toEqual([]);
  });
});

describe("todo reads", () => {
  test("a denied subject reads nothing", async () => {
    const get = spyOn(todoRepository, "get");
    restore.push(() => get.mockRestore());
    const result = await todosService.read({ id: TODO_ID, ctx: todoContext(userActor(), fakePermissions("none").permissions) });
    expect(result).toMatchObject({ ok: false, error: { status: 403 } });
    expect(get).not.toHaveBeenCalled();
  });

  test("the shown permission is the context's level", async () => {
    const result = await todosService.read({ id: TODO_ID, ctx: todoContext(userActor(), fakePermissions("write").permissions) });
    expect(result).toEqual({ ok: true, data: { ...todo, permission: "write" } });
  });
});

describe("todo lists", () => {
  const listSpy = () => {
    const spy = spyOn(todoRepository, "list").mockResolvedValue({ items: [{ ...todo, permission: "admin" }], total: 1 });
    restore.push(() => spy.mockRestore());
    return spy;
  };

  test("a key bound to another app or without a scope lists nothing", async () => {
    const list = listSpy();
    for (const actor of [
      serviceActor({ kind: "resource_bound", appId: "notes", resourceType: "todo", resourceId: TODO_ID }, ["read"]),
      serviceActor({ kind: "resource_bound", appId: "todos", resourceType: "todo", resourceId: TODO_ID }, []),
    ]) {
      const result = await todosService.list({ status: "all", limit: 10, ctx: todoContext(actor, fakePermissions("none").permissions) });
      expect(result).toMatchObject({ ok: false, error: { status: 403 } });
    }
    expect(list).not.toHaveBeenCalled();
  });

  test("a resource-bound key lists only its todo, capped by its scope", async () => {
    const list = listSpy();
    const actor = serviceActor({ kind: "resource_bound", appId: "todos", resourceType: "todo", resourceId: TODO_ID }, ["read"]);
    const result = await todosService.list({ status: "all", limit: 10, ctx: todoContext(actor, fakePermissions("none").permissions) });
    expect(list.mock.calls[0]?.[0]).toMatchObject({ boundTodoId: TODO_ID });
    expect(result).toMatchObject({ ok: true, data: { items: [{ permission: "read" }] } });
  });

  test("an agent account lists what its own grants cover", async () => {
    const list = listSpy();
    const actor = serviceActor({ kind: "agent" }, ["write"]);
    const result = await todosService.list({ status: "all", limit: 10, ctx: todoContext(actor, fakePermissions("none").permissions) });
    expect(list.mock.calls[0]?.[0]).toMatchObject({
      boundTodoId: null,
      accessSubject: { type: "service_account", serviceAccountId: "22222222-2222-4222-8222-222222222222" },
    });
    expect(result).toMatchObject({ ok: true, data: { items: [{ permission: "write" }] } });
  });
});

describe("grant changes", () => {
  const ctx = () => todoContext(userActor(), fakePermissions("none").permissions);
  const share = () => {
    entries.set("a1", manager("a1", USER_ID));
    entries.set("a2", manager("a2", "44444444-4444-4444-8444-444444444444", "write"));
    accessRows = [{ access_id: "a1" }, { access_id: "a2" }];
  };

  test("the last manager cannot be revoked or lowered", async () => {
    transactionDecision("admin");
    share();
    expect(await todoAccessService.revoke({ todoId: TODO_ID, accessId: "a1", ctx: ctx(), locale: "en" }))
      .toMatchObject({ ok: false, error: { code: "LAST_MANAGER", status: 409 } });
    expect(await todoAccessService.update({ todoId: TODO_ID, accessId: "a1", permission: "write", ctx: ctx(), locale: "en" }))
      .toMatchObject({ ok: false, error: { code: "LAST_MANAGER", status: 409 } });
    expect(deleteAccess).not.toHaveBeenCalled();
    expect(updateAccess).not.toHaveBeenCalled();
    expect(events.some((event) => event.startsWith("publish"))).toBeFalse();
  });

  test("resource-bound keys do not count as managers", async () => {
    transactionDecision("admin");
    share();
    entries.set("a3", { id: "a3", principal: { type: "service_account", serviceAccountId: "s1" }, permission: "admin", createdAt: todo.createdAt } as AccessEntry);
    accessRows.push({ access_id: "a3" });
    kindRows = [{ id: "a3", kind: "resource_bound" }];
    expect(await todoAccessService.revoke({ todoId: TODO_ID, accessId: "a1", ctx: ctx(), locale: "en" }))
      .toMatchObject({ ok: false, error: { code: "LAST_MANAGER" } });
  });

  test("another grant can go and announces the access change", async () => {
    transactionDecision("admin");
    share();
    expect((await todoAccessService.revoke({ todoId: TODO_ID, accessId: "a2", ctx: ctx(), locale: "en" })).ok).toBeTrue();
    expect(deleteAccess).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["lock", `publish:${TODO_ID}:access`, "wake"]);
  });

  test("a writer cannot change grants", async () => {
    transactionDecision("write");
    share();
    expect(await todoAccessService.revoke({ todoId: TODO_ID, accessId: "a2", ctx: ctx(), locale: "en" }))
      .toMatchObject({ ok: false, error: { status: 403 } });
    expect(deleteAccess).not.toHaveBeenCalled();
  });

  test("an inactive authority is refused before the todo is locked", async () => {
    const fake = transactionDecision("admin");
    authorityLocked = false;
    expect(await todoAccessService.revoke({ todoId: TODO_ID, accessId: "a2", ctx: ctx(), locale: "en" }))
      .toMatchObject({ ok: false, error: { status: 403 } });
    expect(events).toEqual([]);
    expect(fake.calls).toEqual([]);
  });
});
