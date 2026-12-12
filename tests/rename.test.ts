import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { sql } from "bun";
import { err, fail, ok } from "@k2b/stdlib";
import { todoRepository } from "../src/data/todos";
import * as access from "../src/service/access";
import * as events from "../src/service/events";
import { todosService } from "../src/service/todos";
import type { Todo } from "../src/contracts";
import type { RequestActor } from "@k2b/cloud/server";

const todo: Todo = {
  id: "4f752f48-332f-4c72-89de-e843e0459afb", title: "Original", completed: false,
  createdBy: "11111111-1111-4111-8111-111111111111",
  createdAt: "2026-09-08T16:00:00.000Z", updatedAt: "2026-09-08T16:00:00.000Z",
};

describe("todo title edits", () => {
  const restore: Array<() => void> = [];
  afterEach(() => { for (const reset of restore.splice(0).reverse()) reset(); });

  const setup = () => {
    let committed = false;
    const transaction = spyOn(sql, "begin").mockImplementation(async (...args: unknown[]) => {
      const run = args.find((arg): arg is (tx: typeof sql) => Promise<unknown> => typeof arg === "function");
      if (!run) throw new Error("Missing transaction callback");
      const result = await run(sql);
      committed = true;
      return result;
    });
    const get = spyOn(todoRepository, "get").mockResolvedValue(todo);
    const permission = spyOn(access, "requireTodoPermission").mockResolvedValue(ok("write"));
    const rename = spyOn(todoRepository, "rename").mockResolvedValue({ ...todo, title: "Revised" });
    const publish = spyOn(events, "publishTodoChanged").mockImplementation(async () => { expect(committed).toBeTrue(); });
    restore.push(...[transaction, get, permission, rename, publish].map((mock) => () => mock.mockRestore()));
    const actor: RequestActor = { kind: "user", user: {
      id: todo.createdBy, uid: "test", provider: "local", profile: "user", roles: [],
      givenname: "Test", sn: "User", displayName: "Test User", mail: null, avatarHash: null,
      ipa: null, accountExpires: null, lastLoginLocal: null,
      memberofGroup: [], memberofGroupIds: [], manages: [], managesGroupIds: [],
    } };
    const input = {
      id: todo.id, title: "Revised", expectedUpdatedAt: todo.updatedAt,
      actor,
      accessSubject: { type: "user", userId: todo.createdBy } as const,
    };
    return { input, get, permission, rename, publish };
  };

  test("locks, checks write access and publishes only after commit", async () => {
    const { input, get, permission, rename, publish } = setup();
    expect((await todosService.rename(input)).ok).toBeTrue();
    expect(get).toHaveBeenCalledWith(todo.id, sql, true);
    expect(permission).toHaveBeenCalledWith({ ...input, todoId: todo.id, required: "write" });
    expect(rename).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  test("denies writes without publishing", async () => {
    const { input, permission, rename, publish } = setup();
    permission.mockResolvedValue(fail(err.forbidden("Access denied")));
    expect(await todosService.rename(input)).toMatchObject({ ok: false, error: { status: 403 } });
    expect(rename).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  test("rejects stale drafts and avoids no-op writes", async () => {
    const { input, rename, publish } = setup();
    expect(await todosService.rename({ ...input, expectedUpdatedAt: "2026-09-08T15:00:00.000Z" })).toMatchObject({ ok: false, error: { status: 409 } });
    expect(await todosService.rename({ ...input, title: todo.title })).toEqual(ok(todo));
    expect(rename).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
});
