import type { LiveWebSocketControls } from "@k2b/cloud/browser/live";
import { TODOS_LIVE_WS_TYPE, type TodoLiveServerMessage } from "../live-events";

export const applyTodoLiveMessage = async (
  message: TodoLiveServerMessage,
  controls: LiveWebSocketControls,
  invalidate: () => Promise<unknown>,
): Promise<void> => {
  if (message.type === TODOS_LIVE_WS_TYPE.resync) controls.resetCursor();
  if (message.type === TODOS_LIVE_WS_TYPE.ready || message.type === TODOS_LIVE_WS_TYPE.changed || message.type === TODOS_LIVE_WS_TYPE.resync) {
    await invalidate();
    controls.markApplied(message.payload.cursor);
    return;
  }
  controls.terminate({ code: message.payload.code, message: message.payload.message });
};
