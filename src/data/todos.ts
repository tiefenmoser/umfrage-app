import { sql } from "@k2b/cloud";
import { buildAccessPrincipalCondition, type AccessSubject, type PermissionLevel } from "@k2b/cloud/server";
import { escapeLikePattern } from "@k2b/cloud/services";
import type { Todo, TodoListQuery, TodoListResponse, VisibleTodo } from "../contracts";

type DbTodo = {
  id: string;
  title: string;
  completed_at: Date | string | null;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
  permission?: PermissionLevel;
  total_count?: number;
};

export type SqlClient = typeof sql;

const mapTodo = (row: DbTodo): Todo => ({
  id: row.id,
  title: row.title,
  completed: row.completed_at !== null,
  createdBy: row.created_by,
  createdAt: new Date(row.created_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString(),
});

const permissionFromRank = (rank: number): PermissionLevel =>
  rank >= 3 ? "admin" : rank >= 2 ? "write" : rank >= 1 ? "read" : "none";

const principalCondition = (subject: AccessSubject) =>
  buildAccessPrincipalCondition({
    subject,
    columns: {
      userId: sql`a.user_id`,
      groupId: sql`a.group_id`,
      serviceAccountId: sql`a.service_account_id`,
      authenticatedOnly: sql`a.authenticated_only`,
    },
  });

export const todoRepository = {
  create: async (input: { title: string; createdBy: string }, db: SqlClient = sql): Promise<Todo> => {
    const [row] = await db<DbTodo[]>`
      INSERT INTO todos.todos (title, created_by)
      VALUES (${input.title}, ${input.createdBy}::uuid)
      RETURNING id, title, completed_at, created_by, created_at, updated_at
    `;
    if (!row) throw new Error("Todo insert returned no row");
    return mapTodo(row);
  },

  /** Authorized rows only: the access predicate, binding, filters and limit stay in SQL. */
  list: async (
    input: TodoListQuery & { accessSubject: AccessSubject; boundTodoId: string | null },
    db: SqlClient = sql,
  ): Promise<TodoListResponse> => {
    const pattern = input.query ? `%${escapeLikePattern(input.query.toLowerCase())}%` : null;
    const statusCondition =
      input.status === "open"
        ? sql`t.completed_at IS NULL`
        : input.status === "completed"
          ? sql`t.completed_at IS NOT NULL`
          : sql`TRUE`;
    const rows = await db<(DbTodo & { permission_rank: number })[]>`
      SELECT
        t.id,
        t.title,
        t.completed_at,
        t.created_by,
        t.created_at,
        t.updated_at,
        COUNT(*) OVER()::int AS total_count,
        MAX(CASE a.permission
          WHEN 'admin'::auth.permission_level THEN 3
          WHEN 'write'::auth.permission_level THEN 2
          WHEN 'read'::auth.permission_level THEN 1
          ELSE 0
        END)::int AS permission_rank
      FROM todos.todos t
      JOIN todos.todo_access ta ON ta.todo_id = t.id
      JOIN auth.access a ON a.id = ta.access_id
      WHERE ${principalCondition(input.accessSubject)}
        AND a.permission <> 'none'::auth.permission_level
        AND (${input.boundTodoId}::uuid IS NULL OR t.id = ${input.boundTodoId}::uuid)
        AND ${statusCondition}
        AND (${pattern}::text IS NULL OR LOWER(t.title) LIKE ${pattern} ESCAPE '\\')
      GROUP BY t.id
      ORDER BY t.completed_at NULLS FIRST, t.updated_at DESC, t.id
      LIMIT ${input.limit}
    `;
    return {
      items: rows.map((row) => ({ ...mapTodo(row), permission: permissionFromRank(row.permission_rank) as VisibleTodo["permission"] })),
      total: rows[0]?.total_count ?? 0,
    };
  },

  /** IDs of the todos a subject can read, newest first, for a live collection's keys. */
  listReadableIds: async (
    input: { accessSubject: AccessSubject; boundTodoId: string | null; limit: number },
    db: SqlClient = sql,
  ): Promise<string[]> => {
    const rows = await db<{ id: string }[]>`
      SELECT t.id
      FROM todos.todos t
      WHERE EXISTS (
          SELECT 1 FROM todos.todo_access ta
          JOIN auth.access a ON a.id = ta.access_id
          WHERE ta.todo_id = t.id
            AND ${principalCondition(input.accessSubject)}
            AND a.permission <> 'none'::auth.permission_level
        )
        AND (${input.boundTodoId}::uuid IS NULL OR t.id = ${input.boundTodoId}::uuid)
      ORDER BY t.updated_at DESC, t.id
      LIMIT ${input.limit}
    `;
    return rows.map((row) => row.id);
  },

  /** Locks the row for the rest of the transaction; false when it does not exist. */
  lock: async (id: string, db: SqlClient): Promise<boolean> => {
    const [row] = await db<{ id: string }[]>`SELECT id FROM todos.todos WHERE id = ${id}::uuid FOR UPDATE`;
    return Boolean(row);
  },

  get: async (id: string, db: SqlClient = sql): Promise<Todo | null> => {
    const [row] = await db<DbTodo[]>`
      SELECT id, title, completed_at, created_by, created_at, updated_at
      FROM todos.todos
      WHERE id = ${id}::uuid
    `;
    return row ? mapTodo(row) : null;
  },

  setCompleted: async (input: { id: string; completed: boolean }, db: SqlClient = sql): Promise<Todo | null> => {
    const [row] = await db<DbTodo[]>`
      UPDATE todos.todos
      SET completed_at = CASE WHEN ${input.completed} THEN COALESCE(completed_at, now()) ELSE NULL END,
          updated_at = now()
      WHERE id = ${input.id}::uuid
      RETURNING id, title, completed_at, created_by, created_at, updated_at
    `;
    return row ? mapTodo(row) : null;
  },

  rename: async (input: { id: string; title: string }, db: SqlClient = sql): Promise<Todo | null> => {
    const [row] = await db<DbTodo[]>`
      UPDATE todos.todos SET title = ${input.title}, updated_at = now()
      WHERE id = ${input.id}::uuid
      RETURNING id, title, completed_at, created_by, created_at, updated_at
    `;
    return row ? mapTodo(row) : null;
  },
};
