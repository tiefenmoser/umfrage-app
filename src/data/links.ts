import { sql } from "@k2b/cloud";
import type { SqlClient } from "./forms";

export type StoredLink = { id: string; formId: string; tokenEncrypted: string; createdAt: string };

export const linkRepository = {
  active: async (formId: string, db: SqlClient = sql): Promise<StoredLink | null> => {
    const [row] = await db<{ id: string; form_id: string; token_encrypted: string; created_at: Date | string }[]>`
      SELECT id, form_id, token_encrypted, created_at FROM forms.share_links
      WHERE form_id = ${formId}::uuid AND revoked_at IS NULL
    `;
    return row ? { id: row.id, formId: row.form_id, tokenEncrypted: row.token_encrypted, createdAt: new Date(row.created_at).toISOString() } : null;
  },

  /** The form an active link opens. */
  formIdForHash: async (tokenHash: string, db: SqlClient = sql): Promise<string | null> => {
    const [row] = await db<{ form_id: string }[]>`
      SELECT form_id FROM forms.share_links WHERE token_hash = ${tokenHash} AND revoked_at IS NULL
    `;
    return row?.form_id ?? null;
  },

  revokeActive: async (formId: string, db: SqlClient): Promise<void> => {
    await db`UPDATE forms.share_links SET revoked_at = now() WHERE form_id = ${formId}::uuid AND revoked_at IS NULL`;
  },

  insert: async (
    input: { formId: string; tokenHash: string; tokenEncrypted: string; createdBy: string | null },
    db: SqlClient,
  ): Promise<StoredLink> => {
    const [row] = await db<{ id: string; created_at: Date | string }[]>`
      INSERT INTO forms.share_links (form_id, token_hash, token_encrypted, created_by)
      VALUES (${input.formId}::uuid, ${input.tokenHash}, ${input.tokenEncrypted}, ${input.createdBy}::uuid)
      RETURNING id, created_at
    `;
    if (!row) throw new Error("Share link insert returned no row");
    return { id: row.id, formId: input.formId, tokenEncrypted: input.tokenEncrypted, createdAt: new Date(row.created_at).toISOString() };
  },
};
