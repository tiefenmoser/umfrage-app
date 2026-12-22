import { sql } from "@k2b/cloud";
import { toPgUuidArray } from "@k2b/cloud/services";
import type { ResponseMode } from "../contracts";
import type { Answers } from "../domain/definition";
import { jsonValue, type SqlClient } from "./forms";

type DbResponse = {
  id: string;
  form_version: number;
  user_id: string | null;
  answers: unknown;
  submitted_at: Date | string;
  updated_at: Date | string;
};

export type StoredResponse = {
  id: string;
  version: number;
  userId: string | null;
  answers: Answers;
  submittedAt: string;
  updatedAt: string;
};

/** A row of a page with the position to continue after it. */
export type PagedResponse = StoredResponse & { cursor: ResponseCursor };

const mapResponse = (row: DbResponse): StoredResponse => ({
  id: row.id,
  version: row.form_version,
  userId: row.user_id,
  answers: (jsonValue(row.answers) ?? {}) as Answers,
  submittedAt: new Date(row.submitted_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString(),
});

/**
 * A keyset position: the submission time and ID of the last row read. The time keeps the
 * microseconds of the column (`2026-12-21T10:00:00.123456Z`); a JavaScript date would cut
 * them off, and the last row of a page would sort after its own cursor and be read again.
 */
export type ResponseCursor = { submittedAt: string; id: string };

export const encodeCursor = (cursor: ResponseCursor): string => Buffer.from(JSON.stringify(cursor)).toString("base64url");

/** A UTC time with microseconds that names a real calendar date; Postgres refuses any other. */
const isPosition = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
};

export const decodeCursor = (value: string): ResponseCursor | null => {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<ResponseCursor>;
    if (typeof parsed.submittedAt !== "string" || !isPosition(parsed.submittedAt)) return null;
    if (typeof parsed.id !== "string" || !/^[0-9a-f-]{36}$/i.test(parsed.id)) return null;
    return { submittedAt: parsed.submittedAt, id: parsed.id };
  } catch {
    return null;
  }
};

export const responseRepository = {
  count: async (formId: string, db: SqlClient = sql): Promise<number> => {
    const [row] = await db<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM forms.responses WHERE form_id = ${formId}::uuid`;
    return row?.count ?? 0;
  },

  /**
   * Inserts one response. `userId` is passed only for a tracked form; the
   * database refuses an identity on an anonymous response and a second
   * response of one account.
   */
  insert: async (
    input: { formId: string; version: number; mode: ResponseMode; userId: string | null; answers: Answers },
    db: SqlClient,
  ): Promise<StoredResponse> => {
    const [row] = await db<DbResponse[]>`
      INSERT INTO forms.responses (form_id, form_version, response_mode, user_id, answers)
      VALUES (${input.formId}::uuid, ${input.version}, ${input.mode}, ${input.mode === "tracked" ? input.userId : null}::uuid,
        ${JSON.stringify(input.answers)}::text::jsonb)
      RETURNING id, form_version, user_id, answers, submitted_at, updated_at
    `;
    if (!row) throw new Error("Response insert returned no row");
    return mapResponse(row);
  },

  ownTracked: async (formId: string, userId: string, db: SqlClient = sql): Promise<StoredResponse | null> => {
    const [row] = await db<DbResponse[]>`
      SELECT id, form_version, user_id, answers, submitted_at, updated_at FROM forms.responses
      WHERE form_id = ${formId}::uuid AND user_id = ${userId}::uuid
    `;
    return row ? mapResponse(row) : null;
  },

  updateOwnTracked: async (
    input: { formId: string; userId: string; version: number; answers: Answers },
    db: SqlClient,
  ): Promise<StoredResponse | null> => {
    const [row] = await db<DbResponse[]>`
      UPDATE forms.responses SET answers = ${JSON.stringify(input.answers)}::text::jsonb, form_version = ${input.version}, updated_at = now()
      WHERE form_id = ${input.formId}::uuid AND user_id = ${input.userId}::uuid
      RETURNING id, form_version, user_id, answers, submitted_at, updated_at
    `;
    return row ? mapResponse(row) : null;
  },

  /**
   * One page in submission order; the ID breaks ties, so the cursor always advances. The
   * position goes in and out as text, because a JavaScript date holds only milliseconds.
   */
  page: async (
    input: { formId: string; after: ResponseCursor | null; limit: number },
    db: SqlClient = sql,
  ): Promise<PagedResponse[]> => {
    const rows = await db<(DbResponse & { position: string })[]>`
      SELECT id, form_version, user_id, answers, submitted_at, updated_at,
        to_char(submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS position
      FROM forms.responses
      WHERE form_id = ${input.formId}::uuid
        AND (${input.after?.submittedAt ?? null}::text IS NULL
          OR (submitted_at, id) > (${input.after?.submittedAt ?? null}::text::timestamptz, ${input.after?.id ?? null}::uuid))
      ORDER BY submitted_at, id
      LIMIT ${input.limit}
    `;
    return rows.map((row) => ({ ...mapResponse(row), cursor: { submittedAt: row.position, id: row.id } }));
  },

  displayNames: async (userIds: readonly string[], db: SqlClient = sql): Promise<Map<string, string>> => {
    if (userIds.length === 0) return new Map();
    const rows = await db<{ id: string; display_name: string | null; uid: string }[]>`
      SELECT id, display_name, uid FROM auth.users WHERE id = ANY(${toPgUuidArray([...new Set(userIds)])}::uuid[])
    `;
    return new Map(rows.map((row) => [row.id, row.display_name || row.uid]));
  },
};
