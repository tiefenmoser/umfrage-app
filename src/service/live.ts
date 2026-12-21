import { defineLive } from "@k2b/cloud/events";
import { logger } from "@k2b/cloud/services";
import type { sql } from "@k2b/cloud";
import { TodoLiveEventSchema } from "../live-events";

const log = logger("todos:live");
const CURSOR_TIMEOUT_MS = 1_500;

/** Live updates keyed by todo ID: every reader of a todo may see its updates. */
export const todosLive = defineLive({ appId: "todos", event: TodoLiveEventSchema });

type Executor = typeof sql;

/**
 * Writes the update in `tx`, the transaction that changed the todo. `access`
 * marks a change of who may read it (a new todo or a grant change), so open
 * pages check the key at once and collections gain or lose it.
 */
export const publishTodoChange = (tx: Executor, todoId: string, options: { access?: boolean } = {}): Promise<void> =>
  todosLive.publish(tx, {
    key: todoId,
    data: { type: "todo.changed", todoId },
    ...(options.access ? { access: true as const } : {}),
  });

/** Publishes committed updates now instead of within the next second. */
export const wakeTodoLive = (): void => todosLive.wake();

/**
 * Read before the snapshot. SSR stays available when the live transport is slow
 * or down: `null` makes the island subscribe at the current position.
 */
export const captureTodoLiveCursor = async (): Promise<string | null> => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      todosLive.cursor(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Todos live topic timed out")), CURSOR_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    log.warn("Failed to capture the Todos live cursor", { error: error instanceof Error ? error.message : String(error) });
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
};
