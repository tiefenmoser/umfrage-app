import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { SQL } from "bun";
import { publishedDefinition } from "./fixtures";

/**
 * What only a real database shows. Runs with `CLOUD_TEST_DATABASE_URL` set to a throwaway
 * database whose name ends in `_test`; skipped otherwise.
 */
const url = process.env.CLOUD_TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith("_test")) throw new Error("CLOUD_TEST_DATABASE_URL must name a database ending in _test");

const sql = url ? new SQL(url) : (null as unknown as SQL);
const realCloud = await import("@k2b/cloud");
mock.module("@k2b/cloud", () => ({ ...realCloud, sql }));

const { migrate } = await import("../src/migrate");
const { decodeCursor, encodeCursor, responseRepository } = await import("../src/data/responses");
const { formRepository, versionRepository } = await import("../src/data/forms");
const { validateAnswers } = await import("../src/domain/definition");
type Cursor = ReturnType<typeof decodeCursor>;

describe.skipIf(!url)("responses in Postgres", () => {
  let formId = "";
  beforeAll(async () => {
    // The two platform tables the schema refers to; a Cloud database already has them.
    await sql`CREATE SCHEMA IF NOT EXISTS auth`;
    await sql`CREATE TABLE IF NOT EXISTS auth.users (id UUID PRIMARY KEY)`;
    await sql`CREATE TABLE IF NOT EXISTS auth.access (id UUID PRIMARY KEY)`;
    await migrate();
    const [form] = await sql`
      INSERT INTO forms.forms (title, response_mode, draft) VALUES ('Paging', 'anonymous', ${JSON.stringify(publishedDefinition)}::text::jsonb) RETURNING id
    `;
    formId = form.id;
    await versionRepository.insert(formId, publishedDefinition as never, sql as never);
  });
  afterAll(async () => {
    if (formId) await formRepository.remove(formId, sql as never);
    await sql.close();
  });

  test("pages return each response once, also when several share a millisecond", async () => {
    // Twelve rows within two milliseconds, some at the same microsecond.
    await sql`
      INSERT INTO forms.responses (form_id, form_version, response_mode, answers, submitted_at)
      SELECT ${formId}::uuid, 1, 'anonymous', '{}'::jsonb, '2026-12-21T12:00:00.123001Z'::timestamptz + (n / 2) * interval '199 microseconds'
      FROM generate_series(0, 11) AS n
    `;
    for (const limit of [1, 2, 5]) {
      const seen: string[] = [];
      let after: Cursor = null;
      // One page more than needed at most, so a cursor that does not advance fails instead of looping.
      for (let page = 0; page <= 12; page++) {
        const rows = await responseRepository.page({ formId, after, limit }, sql as never);
        seen.push(...rows.map((row) => row.id));
        if (rows.length < limit) break;
        // As a client sends it back.
        after = decodeCursor(encodeCursor(rows.at(-1)!.cursor));
        expect(after).not.toBeNull();
      }
      expect(seen).toHaveLength(12);
      expect(new Set(seen).size).toBe(12);
    }
  });

  test("an answer with characters the database refuses is stored without them", async () => {
    const checked = validateAnswers(publishedDefinition as never, { name: "a\u0000b\ud800" });
    if (!checked.ok) throw new Error(checked.error.message);
    const stored = await responseRepository.insert(
      { formId, version: 1, mode: "anonymous", userId: null, answers: checked.data.answers },
      sql as never,
    );
    expect(stored.answers).toEqual({ name: "ab" });
  });
});
