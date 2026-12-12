import { type AuthContext, auth } from "@k2b/cloud/server";
import { logger } from "@k2b/cloud/services";
import type { ServerWebSocket } from "bun";
import { Hono } from "hono";
import { upgradeWebSocket } from "hono/bun";
import {
  TODOS_LIVE_WS_TYPE,
  TodoLiveEventSchema,
  TodoLiveClientMessageSchema,
  type TodoLiveServerMessage,
} from "./live-events";
import { latestTodoEventCursor, liveTodoEvents } from "./service/events";

const log = logger("todos:websocket");
const MAX_CLIENT_MESSAGE_LENGTH = 4_000;
const MAX_PENDING_MESSAGES = 4;

type WsContext = {
  socket: ServerWebSocket<unknown>;
  phase: "open" | "subscribed" | "closing";
  streamAbort: AbortController | null;
};

const send = (socket: ServerWebSocket<unknown>, message: TodoLiveServerMessage): boolean => {
  try {
    return socket.send(JSON.stringify(message)) > 0;
  } catch {
    return false;
  }
};

const stopSubscription = (ctx: WsContext) => {
  ctx.streamAbort?.abort();
  ctx.streamAbort = null;
};

const isClosing = (ctx: WsContext) => ctx.phase === "closing";

const closeWithError = (ctx: WsContext, code: string, message: string, closeCode: number) => {
  if (isClosing(ctx)) return;
  ctx.phase = "closing";
  stopSubscription(ctx);
  // A transient stream interruption must reconnect from the last covered
  // snapshot; an explicit error message would terminate the browser client.
  if (closeCode !== 1012) send(ctx.socket, { type: TODOS_LIVE_WS_TYPE.error, payload: { code, message } });
  ctx.socket.close(closeCode, code);
};

const startStream = (ctx: WsContext, after: string) => {
  const abort = new AbortController();
  ctx.streamAbort = abort;
  void (async () => {
    try {
      for await (const event of liveTodoEvents({ after, signal: abort.signal })) {
        if (abort.signal.aborted || ctx.phase !== "subscribed") break;
        const payload = TodoLiveEventSchema.safeParse(event.data);
        if (!payload.success) continue;
        if (!send(ctx.socket, { type: TODOS_LIVE_WS_TYPE.changed, payload: { cursor: event.cursor, event: payload.data } })) {
          closeWithError(ctx, "backpressure", "Live updates exceeded the connection capacity", 1013);
          break;
        }
      }
    } catch (error) {
      if (abort.signal.aborted || ctx.phase === "closing") return;
      if (error instanceof Error && (error.name === "RetentionGapError" || error.name === "CursorMismatchError")) {
        try {
          const cursor = await latestTodoEventCursor();
          if (abort.signal.aborted || isClosing(ctx)) return;
          if (!send(ctx.socket, { type: TODOS_LIVE_WS_TYPE.resync, payload: { cursor } })) {
            closeWithError(ctx, "backpressure", "Live updates exceeded the connection capacity", 1013);
            return;
          }
          startStream(ctx, cursor);
          return;
        } catch {
          closeWithError(ctx, "stream_failed", "Todo live stream failed", 1012);
          return;
        }
      }
      log.error("Todo live stream failed", { error: error instanceof Error ? error.message : String(error) });
      closeWithError(ctx, "stream_failed", "Todo live stream failed", 1012);
    } finally {
      if (ctx.streamAbort === abort) ctx.streamAbort = null;
    }
  })();
};

const subscribe = async (ctx: WsContext, fromCursor: string | null) => {
  if (ctx.phase !== "open") {
    closeWithError(ctx, "already_subscribed", "A live subscription is already active", 1008);
    return;
  }
  const cursor = fromCursor ?? (await latestTodoEventCursor());
  if (isClosing(ctx)) return;
  ctx.phase = "subscribed";
  if (!send(ctx.socket, { type: TODOS_LIVE_WS_TYPE.ready, payload: { cursor } })) {
    closeWithError(ctx, "backpressure", "Live updates exceeded the connection capacity", 1013);
    return;
  }
  startStream(ctx, cursor);
};

const app = new Hono<AuthContext>()
  .use("*", auth.requireRole("authenticated"))
  .use("*", auth.requireUser())
  .get(
    "/",
    upgradeWebSocket(() => {
      let ctx: WsContext | null = null;
      let processing: Promise<void> = Promise.resolve();
      let pendingMessages = 0;
      return {
        onOpen(_, ws) {
          ctx = {
            socket: ws.raw as ServerWebSocket<unknown>,
            phase: "open",
            streamAbort: null,
          };
        },
        onMessage(event) {
          if (!ctx || ctx.phase === "closing") return;
          if (typeof event.data !== "string" || event.data.length > MAX_CLIENT_MESSAGE_LENGTH) {
            closeWithError(ctx, "invalid_message", "Invalid live subscription", 1008);
            return;
          }
          if (pendingMessages >= MAX_PENDING_MESSAGES) {
            closeWithError(ctx, "backpressure", "Too many pending live messages", 1013);
            return;
          }
          let raw: unknown;
          try {
            raw = JSON.parse(event.data);
          } catch {
            closeWithError(ctx, "invalid_json", "Invalid JSON payload", 1008);
            return;
          }
          const message = TodoLiveClientMessageSchema.safeParse(raw);
          if (!message.success) {
            closeWithError(ctx, "invalid_message", "Invalid live subscription", 1008);
            return;
          }
          pendingMessages++;
          const current = ctx;
          processing = processing
            .then(() => subscribe(current, message.data.payload.fromCursor))
            .catch((error) => {
              log.error("Todo live subscription failed", {
                error: error instanceof Error ? error.message : String(error),
              });
              closeWithError(current, "internal_error", "Live subscription failed", 1011);
            })
            .finally(() => {
              pendingMessages = Math.max(0, pendingMessages - 1);
            });
        },
        async onClose() {
          if (!ctx) return;
          ctx.phase = "closing";
          stopSubscription(ctx);
          await processing.catch(() => undefined);
        },
      };
    }),
  );

export default app;
