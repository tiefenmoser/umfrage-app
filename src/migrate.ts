import { sql } from "@k2b/cloud";

export const migrate = async (): Promise<void> => {
  await sql`CREATE SCHEMA IF NOT EXISTS todos`.simple();

  await sql`
    CREATE TABLE IF NOT EXISTS todos.todos (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
      completed_at TIMESTAMPTZ,
      created_by UUID NOT NULL REFERENCES auth.users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();

  await sql`
    CREATE TABLE IF NOT EXISTS todos.todo_access (
      todo_id UUID NOT NULL REFERENCES todos.todos(id) ON DELETE CASCADE,
      access_id UUID NOT NULL REFERENCES auth.access(id) ON DELETE CASCADE,
      PRIMARY KEY (todo_id, access_id)
    )
  `.simple();

  await sql`
    CREATE INDEX IF NOT EXISTS todos_todos_updated_idx
    ON todos.todos (updated_at DESC, id)
  `.simple();

  await sql`
    CREATE INDEX IF NOT EXISTS todos_todo_access_access_idx
    ON todos.todo_access (access_id)
  `.simple();
};
