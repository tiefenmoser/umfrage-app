import { describe, expect, test } from "bun:test";
import type { LiveWebSocketControls } from "@k2b/cloud/browser/live";
import { applyTodoLiveMessage } from "../src/frontend/live";
import { TODOS_LIVE_WS_TYPE } from "../src/live-events";

describe("todo live reconciliation", () => {
  test("forgets an obsolete cursor before covering the replacement snapshot", async () => {
    const events: string[] = [];
    const controls: LiveWebSocketControls = {
      resetCursor: () => events.push("reset"),
      send: () => true,
      markApplied: (cursor) => events.push(`mark:${cursor}`),
      terminate: () => events.push("terminate"),
    };
    await applyTodoLiveMessage(
      { type: TODOS_LIVE_WS_TYPE.resync, payload: { cursor: "s6t.replacement" } },
      controls,
      async () => { events.push("snapshot"); },
    );
    expect(events).toEqual(["reset", "snapshot", "mark:s6t.replacement"]);
  });

  test("failed resynchronization leaves no obsolete resume cursor", async () => {
    let cursor: string | null = "0-0";
    const controls: LiveWebSocketControls = {
      resetCursor: () => { cursor = null; },
      send: () => true,
      markApplied: (next) => { cursor = next ?? null; },
      terminate: () => undefined,
    };
    await expect(applyTodoLiveMessage(
      { type: TODOS_LIVE_WS_TYPE.resync, payload: { cursor: "s6t.replacement" } },
      controls,
      async () => { throw new Error("snapshot failed"); },
    )).rejects.toThrow("snapshot failed");
    expect(cursor).toBeNull();
  });
  test("covers ready cursors only after a fresh snapshot commits", async () => {
    const events: string[] = [];
    const controls: LiveWebSocketControls = { resetCursor: () => undefined, send: () => true,
      markApplied: (cursor) => events.push(`mark:${cursor}`),
      terminate: () => events.push("terminate"),
    };
    await applyTodoLiveMessage(
      { type: TODOS_LIVE_WS_TYPE.ready, payload: { cursor: "12-0" } },
      controls,
      async () => events.push("invalidate"),
    );
    expect(events).toEqual(["invalidate", "mark:12-0"]);
  });

  test("does not advance a cursor after failed reconciliation", async () => {
    let marked = false;
    const controls: LiveWebSocketControls = { resetCursor: () => undefined, send: () => true, markApplied: () => (marked = true), terminate: () => undefined };
    await expect(
      applyTodoLiveMessage(
        {
          type: TODOS_LIVE_WS_TYPE.changed,
          payload: { cursor: "13-0", event: { type: "todos.changed", at: "2026-08-21T15:30:00.000Z" } },
        },
        controls,
        async () => {
          throw new Error("refresh failed");
        },
      ),
    ).rejects.toThrow("refresh failed");
    expect(marked).toBeFalse();
  });

  test("terminates explicit server errors", async () => {
    const errors: string[] = [];
    const controls: LiveWebSocketControls = { resetCursor: () => undefined, send: () => true,
      markApplied: () => undefined,
      terminate: (error) => errors.push(error.code),
    };
    await applyTodoLiveMessage(
      { type: TODOS_LIVE_WS_TYPE.error, payload: { code: "stream_failed", message: "Failed" } },
      controls,
      async () => undefined,
    );
    expect(errors).toEqual(["stream_failed"]);
  });
});
