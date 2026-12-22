import { sql } from "@k2b/cloud";
import { toPgUuidArray } from "@k2b/cloud/services";
import type { FormSummary } from "../domain/evaluation";
import { jsonValue, type SqlClient } from "./forms";

export type StoredResult = {
  formId: string;
  version: number;
  summary: unknown;
  responseCount: number;
  computedAt: string;
  stale: boolean;
};

type DbResult = {
  form_id: string;
  form_version: number;
  summary: unknown;
  response_count: number;
  computed_at: Date | string;
  stale: boolean;
};

const mapResult = (row: DbResult): StoredResult => ({
  formId: row.form_id,
  version: row.form_version,
  summary: jsonValue(row.summary),
  responseCount: row.response_count,
  computedAt: new Date(row.computed_at).toISOString(),
  stale: row.stale,
});

export const resultRepository = {
  get: async (formId: string, db: SqlClient = sql): Promise<StoredResult | null> => {
    const [row] = await db<DbResult[]>`
      SELECT form_id, form_version, summary, response_count, computed_at, stale FROM forms.results WHERE form_id = ${formId}::uuid
    `;
    return row ? mapResult(row) : null;
  },

  /** Outdates the evaluation; a form closed or reopened by hand is also tried again after a failure. */
  markStale: async (formId: string, db: SqlClient): Promise<void> => {
    await db`UPDATE forms.results SET stale = true WHERE form_id = ${formId}::uuid`;
    await db`DELETE FROM forms.result_failures WHERE form_id = ${formId}::uuid`;
  },

  markManyStale: async (formIds: readonly string[], db: SqlClient): Promise<void> => {
    if (formIds.length === 0) return;
    await db`UPDATE forms.results SET stale = true WHERE form_id = ANY(${toPgUuidArray([...formIds])}::uuid[])`;
    await db`DELETE FROM forms.result_failures WHERE form_id = ANY(${toPgUuidArray([...formIds])}::uuid[])`;
  },

  /**
   * Marks the results work of a form as failed for good: the scan leaves it out until the
   * form is closed or reopened again. A form deleted in the meantime gets no marker.
   */
  recordFailure: async (formId: string, db: SqlClient = sql): Promise<void> => {
    await db`
      INSERT INTO forms.result_failures (form_id)
      SELECT id FROM forms.forms WHERE id = ${formId}::uuid
      ON CONFLICT (form_id) DO UPDATE SET failed_at = now()
    `;
  },

  /** A fresh evaluation replaces the last one and waits for its notification again. */
  save: async (input: { formId: string; version: number; summary: FormSummary }, db: SqlClient): Promise<StoredResult> => {
    const [row] = await db<DbResult[]>`
      INSERT INTO forms.results (form_id, form_version, summary, response_count, computed_at, stale, notified_at)
      VALUES (${input.formId}::uuid, ${input.version}, ${JSON.stringify(input.summary)}::text::jsonb, ${input.summary.responses}, now(), false, NULL)
      ON CONFLICT (form_id) DO UPDATE SET
        form_version = EXCLUDED.form_version,
        summary = EXCLUDED.summary,
        response_count = EXCLUDED.response_count,
        computed_at = EXCLUDED.computed_at,
        stale = false,
        notified_at = NULL
      RETURNING form_id, form_version, summary, response_count, computed_at, stale
    `;
    if (!row) throw new Error("Result upsert returned no row");
    await db`DELETE FROM forms.result_failures WHERE form_id = ${input.formId}::uuid`;
    return mapResult(row);
  },

  /**
   * Closed forms whose results work is not done: no current evaluation, or one not announced
   * yet. Forms with a recorded failure are left out. Paged by id, so every pending form is
   * reached even while earlier ones wait for a retry.
   */
  pendingWork: async (input: { after: string | null; limit: number }, db: SqlClient = sql): Promise<string[]> => {
    const rows = await db<{ id: string }[]>`
      SELECT f.id FROM forms.forms f
      LEFT JOIN forms.results r ON r.form_id = f.id
      WHERE f.status = 'closed' AND f.published_version IS NOT NULL
        AND (r.form_id IS NULL OR r.stale OR r.notified_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM forms.result_failures e WHERE e.form_id = f.id)
        AND (${input.after}::uuid IS NULL OR f.id > ${input.after}::uuid)
      ORDER BY f.id
      LIMIT ${input.limit}
    `;
    return rows.map((row) => row.id);
  },

  /** The current evaluation of a closed form while its notification was not sent yet. */
  pendingNotification: async (
    formId: string,
    db: SqlClient = sql,
  ): Promise<{ formId: string; title: string; createdBy: string | null; locale: string; responses: number; computedAt: string } | null> => {
    const [row] = await db<
      { form_id: string; title: string; created_by: string | null; locale: string; response_count: number; computed_at: Date | string }[]
    >`
      SELECT r.form_id, f.title, f.created_by, f.locale, r.response_count, r.computed_at
      FROM forms.results r JOIN forms.forms f ON f.id = r.form_id
      WHERE r.form_id = ${formId}::uuid AND r.notified_at IS NULL AND NOT r.stale AND f.status = 'closed'
    `;
    return row
      ? {
          formId: row.form_id,
          title: row.title,
          createdBy: row.created_by,
          locale: row.locale,
          responses: row.response_count,
          computedAt: new Date(row.computed_at).toISOString(),
        }
      : null;
  },

  /**
   * Marks only the evaluation that was announced; a newer one waits for its own notification.
   * JavaScript keeps milliseconds, so the stored time is compared at that precision.
   */
  markNotified: async (formId: string, computedAt: string, db: SqlClient = sql): Promise<void> => {
    await db`UPDATE forms.results SET notified_at = now() WHERE form_id = ${formId}::uuid AND date_trunc('milliseconds', computed_at) = ${computedAt}::timestamptz`;
  },
};
