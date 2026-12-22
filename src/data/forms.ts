import { sql } from "@k2b/cloud";
import { buildAccessPrincipalCondition, getEffectivePermissions, type AccessSubject, type PermissionLevel } from "@k2b/cloud/server";
import { escapeLikePattern, toPgUuidArray } from "@k2b/cloud/services";
import type { Form, FormListQuery, FormStatus, ResponseMode, VisibleForm } from "../contracts";
import type { FormDefinition } from "../domain/definition";
import type { FormKindId } from "../domain/form-kinds";

export type SqlClient = typeof sql;

type DbForm = {
  id: string;
  kind: FormKindId;
  title: string;
  description: string;
  status: FormStatus;
  response_mode: ResponseMode;
  due_at: Date | string | null;
  closed_at: Date | string | null;
  published_version: number | null;
  response_count: number;
  created_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

export type StoredForm = Form & { draft: unknown; locale: string };

const iso = (value: Date | string): string => new Date(value).toISOString();
/** A `jsonb` column as a value, whether the driver parsed it or not. */
export const jsonValue = (value: unknown): unknown => (typeof value === "string" ? JSON.parse(value) : value);
const isoOrNull = (value: Date | string | null): string | null => (value === null ? null : iso(value));

const mapForm = (row: DbForm): Form => ({
  id: row.id,
  kind: row.kind,
  title: row.title,
  description: row.description,
  status: row.status,
  responseMode: row.response_mode,
  dueAt: isoOrNull(row.due_at),
  closedAt: isoOrNull(row.closed_at),
  publishedVersion: row.published_version,
  responseCount: row.response_count,
  createdBy: row.created_by,
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
});

const permissionFromRank = (rank: number): PermissionLevel => (rank >= 3 ? "admin" : rank >= 2 ? "write" : rank >= 1 ? "read" : "none");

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

/** The columns of one form, with its response count from the index on `responses`. Built per query: `sql` binds at platform start. */
const formColumns = () => sql`
  f.id, f.kind, f.title, f.description, f.status, f.response_mode, f.due_at, f.closed_at,
  f.published_version, f.created_by, f.created_at, f.updated_at,
  (SELECT COUNT(*)::int FROM forms.responses r WHERE r.form_id = f.id) AS response_count
`;

export const formRepository = {
  create: async (
    input: { title: string; description: string; responseMode: ResponseMode; kind: FormKindId; draft: FormDefinition; locale: string; createdBy: string },
    db: SqlClient = sql,
  ): Promise<Form> => {
    const [row] = await db<{ id: string }[]>`
      INSERT INTO forms.forms (kind, title, description, response_mode, draft, locale, created_by)
      VALUES (${input.kind}, ${input.title}, ${input.description}, ${input.responseMode}, ${JSON.stringify(input.draft)}::text::jsonb, ${input.locale}, ${input.createdBy}::uuid)
      RETURNING id
    `;
    if (!row) throw new Error("Form insert returned no row");
    const form = await formRepository.get(row.id, db);
    if (!form) throw new Error("Created form could not be read");
    return form;
  },

  /** Authorized rows only: the access predicate, binding, filters and limit stay in SQL. */
  list: async (
    input: FormListQuery & { accessSubject: AccessSubject; boundFormId: string | null },
    db: SqlClient = sql,
  ): Promise<{ items: (Form & { permission: PermissionLevel })[]; total: number }> => {
    const pattern = input.query ? `%${escapeLikePattern(input.query.toLowerCase())}%` : null;
    const status = input.status === "all" ? null : input.status;
    const rows = await db<(DbForm & { permission_rank: number; total_count: number })[]>`
      SELECT ${formColumns()}, granted.permission_rank, COUNT(*) OVER()::int AS total_count
      FROM forms.forms f
      JOIN LATERAL (
        SELECT MAX(CASE a.permission
          WHEN 'admin'::auth.permission_level THEN 3
          WHEN 'write'::auth.permission_level THEN 2
          WHEN 'read'::auth.permission_level THEN 1
          ELSE 0
        END)::int AS permission_rank
        FROM forms.form_access fa
        JOIN auth.access a ON a.id = fa.access_id
        WHERE fa.form_id = f.id
          AND ${principalCondition(input.accessSubject)}
          AND a.permission <> 'none'::auth.permission_level
      ) granted ON granted.permission_rank > 0
      WHERE (${input.boundFormId}::uuid IS NULL OR f.id = ${input.boundFormId}::uuid)
        AND (${status}::text IS NULL OR f.status = ${status})
        AND (${pattern}::text IS NULL OR LOWER(f.title) LIKE ${pattern} ESCAPE '\\')
      ORDER BY f.updated_at DESC, f.id
      LIMIT ${input.limit}
    `;
    return {
      items: rows.map((row) => ({ ...mapForm(row), permission: permissionFromRank(row.permission_rank) })),
      total: rows[0]?.total_count ?? 0,
    };
  },

  get: async (id: string, db: SqlClient = sql): Promise<StoredForm | null> => {
    const [row] = await db<(DbForm & { draft: unknown; locale: string })[]>`
      SELECT ${formColumns()}, f.draft, f.locale FROM forms.forms f WHERE f.id = ${id}::uuid
    `;
    return row ? { ...mapForm(row), draft: jsonValue(row.draft), locale: row.locale } : null;
  },

  /** What a person's current grants on a form allow, their groups' included. */
  userPermission: async (id: string, userId: string, db: SqlClient = sql): Promise<PermissionLevel> => {
    const [permission] = await getEffectivePermissions(
      { accessIds: sql`SELECT access_id FROM forms.form_access WHERE form_id = ${id}::uuid`, subjects: [{ type: "user", userId }] },
      db,
    );
    return permission ?? "none";
  },

  /** Locks the row for the rest of the transaction; false when it does not exist. */
  lock: async (id: string, db: SqlClient): Promise<boolean> => {
    const [row] = await db<{ id: string }[]>`SELECT id FROM forms.forms WHERE id = ${id}::uuid FOR UPDATE`;
    return Boolean(row);
  },

  update: async (
    input: { id: string; title?: string; description?: string; responseMode?: ResponseMode; dueAt?: string | null },
    db: SqlClient,
  ): Promise<void> => {
    await db`
      UPDATE forms.forms SET
        title = COALESCE(${input.title ?? null}, title),
        description = COALESCE(${input.description ?? null}, description),
        response_mode = COALESCE(${input.responseMode ?? null}, response_mode),
        due_at = CASE WHEN ${input.dueAt !== undefined} THEN ${input.dueAt ?? null}::timestamptz ELSE due_at END,
        updated_at = now()
      WHERE id = ${input.id}::uuid
    `;
  },

  saveDraft: async (id: string, draft: FormDefinition, db: SqlClient): Promise<void> => {
    await db`UPDATE forms.forms SET draft = ${JSON.stringify(draft)}::text::jsonb, updated_at = now() WHERE id = ${id}::uuid`;
  },

  setStatus: async (input: { id: string; status: FormStatus; dueAt?: string; publishedVersion?: number }, db: SqlClient): Promise<void> => {
    await db`
      UPDATE forms.forms SET
        status = ${input.status},
        closed_at = CASE WHEN ${input.status} = 'closed' THEN now() ELSE NULL END,
        due_at = COALESCE(${input.dueAt ?? null}::timestamptz, due_at),
        published_version = COALESCE(${input.publishedVersion ?? null}::int, published_version),
        updated_at = now()
      WHERE id = ${input.id}::uuid
    `;
  },

  remove: async (id: string, db: SqlClient): Promise<boolean> => {
    const result = await db`DELETE FROM forms.forms WHERE id = ${id}::uuid`;
    return result.count > 0;
  },

  /** Open forms whose due date passed, locked for the caller's transaction; others skip them. */
  lockExpired: async (limit: number, db: SqlClient): Promise<string[]> => {
    const rows = await db<{ id: string }[]>`
      SELECT id FROM forms.forms
      WHERE status = 'open' AND due_at <= now()
      ORDER BY due_at, id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    `;
    return rows.map((row) => row.id);
  },

  closeMany: async (ids: readonly string[], db: SqlClient): Promise<void> => {
    if (ids.length === 0) return;
    await db`
      UPDATE forms.forms SET status = 'closed', closed_at = now(), updated_at = now()
      WHERE id = ANY(${toPgUuidArray([...ids])}::uuid[])
    `;
  },
};

export const versionRepository = {
  latest: async (formId: string, db: SqlClient = sql): Promise<{ version: number; definition: unknown } | null> => {
    const [row] = await db<{ version: number; definition: unknown }[]>`
      SELECT f.published_version AS version, v.definition
      FROM forms.forms f
      JOIN forms.form_versions v ON v.form_id = f.id AND v.version = f.published_version
      WHERE f.id = ${formId}::uuid
    `;
    return row ? { version: row.version, definition: jsonValue(row.definition) } : null;
  },

  all: async (formId: string, db: SqlClient = sql): Promise<{ version: number; definition: unknown; publishedAt: string }[]> => {
    const rows = await db<{ version: number; definition: unknown; published_at: Date | string }[]>`
      SELECT version, definition, published_at FROM forms.form_versions
      WHERE form_id = ${formId}::uuid
      ORDER BY version
    `;
    return rows.map((row) => ({ version: row.version, definition: jsonValue(row.definition), publishedAt: iso(row.published_at) }));
  },

  insert: async (formId: string, definition: FormDefinition, db: SqlClient): Promise<number> => {
    const [row] = await db<{ version: number }[]>`
      INSERT INTO forms.form_versions (form_id, version, definition)
      SELECT ${formId}::uuid, COALESCE(MAX(version), 0) + 1, ${JSON.stringify(definition)}::text::jsonb
      FROM forms.form_versions WHERE form_id = ${formId}::uuid
      RETURNING version
    `;
    if (!row) throw new Error("Form version insert returned no row");
    return row.version;
  },
};
