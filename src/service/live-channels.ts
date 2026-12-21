import { sql } from "@k2b/cloud";
import type { LiveViewer } from "@k2b/cloud/events";
import { actorCredentialScopeCeiling, getEffectivePermissions, hasPermission, type PermissionLevel } from "@k2b/cloud/server";
import { z } from "zod";
import { todoRepository } from "../data/todos";
import { collectionScope, lowerPermission, TODOS_SCOPE_APP } from "./context";

/** Cloud follows at most this many keys of one subscription. */
const MAX_FOLLOWED_TODOS = 1_000;

const viewerScope = (viewer: LiveViewer) =>
  collectionScope({
    actor: viewer.actor,
    accessSubject: viewer.accessSubject,
    ceiling: actorCredentialScopeCeiling(viewer.actor, TODOS_SCOPE_APP),
  });

/** Same decision as the API: the grant, the exact binding of a resource-bound key, then the credential ceiling. */
export const viewerMayRead = (viewer: LiveViewer, todoId: string, granted: PermissionLevel): boolean => {
  const scope = viewerScope(viewer);
  if (!scope.ok) return false;
  if (scope.data.boundTodoId !== null && scope.data.boundTodoId !== todoId) return false;
  return hasPermission(lowerPermission(granted, scope.data.ceiling), "read");
};

/** Viewers who may read one todo, with one grant query for all of them. Keys are todo IDs. */
const todoReaders = async (todoId: string, viewers: readonly LiveViewer[]): Promise<ReadonlySet<string>> => {
  if (!z.string().uuid().safeParse(todoId).success) return new Set();
  const levels = await getEffectivePermissions({
    accessIds: sql`SELECT access_id FROM todos.todo_access WHERE todo_id = ${todoId}::uuid`,
    subjects: viewers.map((viewer) => viewer.accessSubject),
  });
  return new Set(viewers.filter((viewer, index) => viewerMayRead(viewer, todoId, levels[index] ?? "none")).map((viewer) => viewer.id));
};

/** `all` follows every todo its viewer can read, like the list; new todos and grant changes publish `access: true`. */
export const todosLiveChannels = {
  all: {
    scope: z.object({}).strict(),
    collection: true as const,
    keys: async (_scope: unknown, viewer: LiveViewer) => {
      const scope = viewerScope(viewer);
      if (!scope.ok) return [];
      return todoRepository.listReadableIds({
        accessSubject: scope.data.accessSubject,
        boundTodoId: scope.data.boundTodoId,
        limit: MAX_FOLLOWED_TODOS,
      });
    },
    authorize: todoReaders,
  },
};
