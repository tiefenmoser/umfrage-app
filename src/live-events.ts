import { z } from "zod";

export const TODOS_LIVE_WS_TYPE = {
  subscribe: "todos.live.subscribe",
  ready: "todos.live.ready",
  changed: "todos.live.changed",
  resync: "todos.live.resync",
  revoked: "todos.live.revoked",
  error: "todos.live.error",
} as const;

// Cursors are opaque. Sync validates their topic identity and replay coverage.
export const TodoEventCursorSchema = z.string().min(1).max(1024);

export const TodoLiveEventSchema = z.object({
  type: z.literal("todos.changed"),
  at: z.string().datetime(),
});

export type TodoLiveEvent = z.infer<typeof TodoLiveEventSchema>;

export const TodoLiveClientMessageSchema = z.object({
  type: z.literal(TODOS_LIVE_WS_TYPE.subscribe),
  payload: z.object({ fromCursor: TodoEventCursorSchema.nullable() }),
});

export type TodoLiveClientMessage = z.infer<typeof TodoLiveClientMessageSchema>;

const TodoLiveServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal(TODOS_LIVE_WS_TYPE.resync),
    payload: z.object({ cursor: TodoEventCursorSchema }),
  }),
  z.object({
    type: z.literal(TODOS_LIVE_WS_TYPE.ready),
    payload: z.object({ cursor: TodoEventCursorSchema }),
  }),
  z.object({
    type: z.literal(TODOS_LIVE_WS_TYPE.changed),
    payload: z.object({ cursor: TodoEventCursorSchema, event: TodoLiveEventSchema }),
  }),
  z.object({
    type: z.literal(TODOS_LIVE_WS_TYPE.revoked),
    payload: z.object({ code: z.string().min(1), message: z.string().min(1) }),
  }),
  z.object({
    type: z.literal(TODOS_LIVE_WS_TYPE.error),
    payload: z.object({ code: z.string().min(1), message: z.string().min(1) }),
  }),
]);

export type TodoLiveServerMessage = z.infer<typeof TodoLiveServerMessageSchema>;

export const parseTodoLiveServerMessage = (raw: string): TodoLiveServerMessage | null => {
  try {
    const parsed = TodoLiveServerMessageSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};
