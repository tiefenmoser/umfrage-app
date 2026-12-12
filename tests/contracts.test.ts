import { describe, expect, test } from "bun:test";
import { CreateTodoSchema, TodoListQuerySchema, TodoViewSchema, UpdateTodoSchema } from "../src/contracts";
import { TODOS_LIVE_WS_TYPE, parseTodoLiveServerMessage } from "../src/live-events";
import { TODO_NOTIFICATIONS } from "../src/notifications";

describe("Todo contracts", () => {
  test("normalizes a title and supplies conservative list defaults", () => {
    expect(CreateTodoSchema.parse({ title: "  Ship the starter  " })).toEqual({ title: "Ship the starter" });
    expect(TodoListQuerySchema.parse({})).toEqual({ status: "open", limit: 100 });
  });

  test("rejects empty and unknown input", () => {
    expect(CreateTodoSchema.safeParse({ title: "   " }).success).toBeFalse();
    expect(CreateTodoSchema.safeParse({ title: "Valid", extra: true }).success).toBeFalse();
  });

  test("validates title edits and requires the reviewed version", () => {
    const expectedUpdatedAt = "2026-09-08T16:00:00.000Z";
    expect(UpdateTodoSchema.parse({ title: "  Revised task  ", expectedUpdatedAt })).toEqual({ title: "Revised task", expectedUpdatedAt });
    for (const input of [
      { title: "Revised task" },
      { title: "   ", expectedUpdatedAt },
      { title: "x".repeat(161), expectedUpdatedAt },
      { title: "Task", expectedUpdatedAt: "invalid" },
      { title: "Task", expectedUpdatedAt, completed: true },
    ]) expect(UpdateTodoSchema.safeParse(input).success).toBeFalse();
  });

  test("notification rendering links back to the resource", () => {
    const id = "4f752f48-332f-4c72-89de-e843e0459afb";
    expect(TODO_NOTIFICATIONS.todoCompleted.render({ todoId: id, title: "Review starter" }, { locale: "en" })).toEqual({
      title: "Completed: Review starter",
      body: "A shared todo was completed.",
      targetHref: `/app/todos/${id}`,
    });
  });

  test("keeps view state reloadable and validates live messages", () => {
    expect(TodoViewSchema.parse(undefined)).toBe("cards");
    expect(TodoViewSchema.parse("table")).toBe("table");
    expect(
      parseTodoLiveServerMessage(
        JSON.stringify({
          type: TODOS_LIVE_WS_TYPE.changed,
          payload: {
            cursor: "12-0",
            event: { type: "todos.changed", at: "2026-08-21T15:30:00.000Z" },
          },
        }),
      ),
    ).toEqual({
      type: TODOS_LIVE_WS_TYPE.changed,
      payload: {
        cursor: "12-0",
        event: { type: "todos.changed", at: "2026-08-21T15:30:00.000Z" },
      },
    });
    expect(parseTodoLiveServerMessage('{"type":"todos.live.changed"}')).toBeNull();
  });
});
