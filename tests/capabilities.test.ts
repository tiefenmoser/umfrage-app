import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { assertCapabilityReview, checkActionReviewMessages, compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { completionFormsFor, todosCapabilities } from "../src/capabilities";
import type { VisibleTodo } from "../src/contracts";
import { todosService } from "../src/service";
import { authorityOf, TODO_ID, USER_ID, userActor } from "./fixtures";

const todo: VisibleTodo = {
  id: TODO_ID, title: "Review starter", completed: false, createdBy: USER_ID,
  createdAt: "2026-08-21T15:00:00.000Z", updatedAt: "2026-08-21T15:30:00.000Z", permission: "write",
};
const action = todosCapabilities.actions!["todo.set-completed"];
const slots = { todo: { kind: "object" as const, title: todo.title, ref: { type: "todos.todo", id: TODO_ID }, icon: "ti ti-checklist" } };

const invocation = (overrides: Partial<CapabilityExecutionContext> = {}): CapabilityExecutionContext => {
  const actor = userActor();
  const authority = authorityOf(actor);
  return {
    authority, actor, accessSubject: authority.accessSubject, user: actor.kind === "user" ? actor.user : null,
    target: { type: "todos.todo", id: TODO_ID }, locale: "en", signal: new AbortController().signal,
    ...overrides,
  } as CapabilityExecutionContext;
};

const restore: Array<() => void> = [];
afterEach(() => { for (const reset of restore.splice(0)) reset(); });
const readReturns = (result: Awaited<ReturnType<typeof todosService.read>>) => {
  const spy = spyOn(todosService, "read").mockResolvedValue(result);
  restore.push(() => spy.mockRestore());
  return spy;
};

describe("todo.set-completed", () => {
  test("targets one todo, is reviewed and declares a shared reach", () => {
    const [manifest] = compileCapabilityManifest("todos", todosCapabilities).actions;
    expect(action.policy).toEqual({ silent: "shared" });
    // Cloud projects a silent policy to the rememberable approval older clients understand.
    expect(manifest).toMatchObject({ localId: "todo.set-completed", target: "todo", destructive: false, review: true, approval: "rememberable" });
    expect(action.input.safeParse({ completed: true, expectedUpdatedAt: todo.updatedAt }).success).toBeTrue();
    expect(action.input.safeParse({ id: TODO_ID, completed: true, expectedUpdatedAt: todo.updatedAt }).success).toBeFalse();
  });

  test("review sentences are complete in every locale", () => {
    for (const completed of [true, false]) {
      expect(checkActionReviewMessages({ locales: ["en", "de"], forms: (locale) => completionFormsFor(locale, completed), slots })).toEqual([]);
    }
    expect(completionFormsFor("de-AT", true).locale).toBe("de");
    expect(completionFormsFor("fr", false).locale).toBe("en");
  });

  test("the review names the target todo and checks the reviewed version", async () => {
    const read = readReturns({ ok: true, data: todo });
    const result = await action.review!({ completed: true, expectedUpdatedAt: todo.updatedAt }, invocation());
    expect(read.mock.calls[0]?.[0]).toMatchObject({ id: TODO_ID });
    expect(result.ok).toBeTrue();
    if (!result.ok) return;
    assertCapabilityReview(result.data);
    expect(result.data).toMatchObject({ scope: `todo:${TODO_ID}`, slots: { todo: { title: todo.title } } });

    const stale = await action.review!({ completed: true, expectedUpdatedAt: "2026-08-21T15:00:00.000Z" }, invocation());
    expect(stale).toMatchObject({ ok: false, error: { status: 409 } });
  });

  test("a call without an authority or a todo target is refused before any read", async () => {
    const read = readReturns({ ok: true, data: todo });
    const input = { completed: true, expectedUpdatedAt: todo.updatedAt };
    expect(await action.review!(input, invocation({ authority: undefined }))).toMatchObject({ ok: false, error: { status: 403 } });
    expect(await action.review!(input, invocation({ target: undefined }))).toMatchObject({ ok: false, error: { status: 400 } });
    expect(await action.run(input, invocation({ target: { type: "notes.note", id: TODO_ID } }))).toMatchObject({ ok: false, error: { status: 400 } });
    expect(read).not.toHaveBeenCalled();
  });
});
