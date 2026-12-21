import { z } from "zod";

/**
 * A live update names one changed todo. Readers load the authorized snapshot again;
 * the event carries nothing beyond the ID, because every reader of the key may see it.
 */
export const TodoLiveEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("todo.changed"), todoId: z.string().uuid() }).strict(),
]);

export type TodoLiveEvent = z.infer<typeof TodoLiveEventSchema>;

/** The channel that follows every todo its viewer can read. */
export const TODOS_LIVE_CHANNEL = "all";
export const TODOS_LIVE_URL = "/api/todos/live";
