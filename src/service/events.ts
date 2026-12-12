import { lazySync } from "@k2b/cloud";
import type { Sync } from "@k2b/sync";
import { logger } from "@k2b/cloud/services";
import type { TodoLiveEvent } from "../live-events";

const log = logger("todos:events");
// Invalidation history is disposable; Postgres owns the todos. Keep at most a
// day of replay within a 1 MiB budget. Older/slow clients reload their snapshot.
export const createTodoEventTopic = (sync: Sync) => sync.topic<TodoLiveEvent>({
  id: "todos.changes",
  retention: { maxAgeMs: 24 * 60 * 60 * 1_000, maxBytes: 1024 * 1024 },
});
export const todoEvents = lazySync(createTodoEventTopic);
const todoEventsHub = lazySync(() => todoEvents().hub());

export const publishTodoChanged = async (): Promise<void> => {
  try {
    await todoEvents().publish({
      data: { type: "todos.changed", at: new Date().toISOString() },
    });
  } catch (error) {
    log.warn("Failed to publish Todo live invalidation", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
};

export const liveTodoEvents = (config: { after: string; signal: AbortSignal }) =>
  todoEventsHub().subscribe(config);

export const latestTodoEventCursor = (): Promise<string> => todoEvents().head();

export const captureTodoEventCursor = async (): Promise<string | null> => {
  try {
    return await latestTodoEventCursor();
  } catch (error) {
    log.warn("Failed to capture Todo event cursor", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
};
