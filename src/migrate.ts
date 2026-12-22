import { sql } from "@k2b/cloud";

/**
 * Short, repeatable schema setup. It leaves the starter's old `todos` schema
 * alone: operators drop it by hand (see the README).
 */
export const migrate = async (): Promise<void> => {
  await sql`CREATE SCHEMA IF NOT EXISTS forms`.simple();

  await sql`
    CREATE TABLE IF NOT EXISTS forms.forms (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      kind TEXT NOT NULL DEFAULT 'survey',
      title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
      description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'closed')),
      response_mode TEXT NOT NULL CHECK (response_mode IN ('anonymous', 'tracked')),
      draft JSONB NOT NULL,
      published_version INT,
      due_at TIMESTAMPTZ,
      closed_at TIMESTAMPTZ,
      locale TEXT NOT NULL DEFAULT 'en',
      created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();

  await sql`
    CREATE TABLE IF NOT EXISTS forms.form_versions (
      form_id UUID NOT NULL REFERENCES forms.forms(id) ON DELETE CASCADE,
      version INT NOT NULL CHECK (version > 0),
      definition JSONB NOT NULL,
      published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (form_id, version)
    )
  `.simple();

  await sql`
    CREATE TABLE IF NOT EXISTS forms.form_access (
      form_id UUID NOT NULL REFERENCES forms.forms(id) ON DELETE CASCADE,
      access_id UUID NOT NULL REFERENCES auth.access(id) ON DELETE CASCADE,
      PRIMARY KEY (form_id, access_id)
    )
  `.simple();

  // A share link is a credential: looked up by its hash, kept encrypted for managers to show again.
  await sql`
    CREATE TABLE IF NOT EXISTS forms.share_links (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      form_id UUID NOT NULL REFERENCES forms.forms(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      token_encrypted TEXT NOT NULL,
      created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      revoked_at TIMESTAMPTZ
    )
  `.simple();

  // response_mode is copied from the form, so the database itself keeps anonymous answers free of identities.
  await sql`
    CREATE TABLE IF NOT EXISTS forms.responses (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      form_id UUID NOT NULL REFERENCES forms.forms(id) ON DELETE CASCADE,
      form_version INT NOT NULL,
      response_mode TEXT NOT NULL CHECK (response_mode IN ('anonymous', 'tracked')),
      user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
      answers JSONB NOT NULL,
      submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT responses_identity_matches_mode CHECK ((response_mode = 'anonymous') = (user_id IS NULL)),
      FOREIGN KEY (form_id, form_version) REFERENCES forms.form_versions(form_id, version) ON DELETE CASCADE
    )
  `.simple();

  await sql`
    CREATE TABLE IF NOT EXISTS forms.results (
      form_id UUID PRIMARY KEY REFERENCES forms.forms(id) ON DELETE CASCADE,
      form_version INT NOT NULL,
      summary JSONB NOT NULL,
      response_count INT NOT NULL,
      computed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      stale BOOLEAN NOT NULL DEFAULT false,
      notified_at TIMESTAMPTZ
    )
  `.simple();

  // A form whose results job failed for good; it is tried again once closed or reopened.
  await sql`
    CREATE TABLE IF NOT EXISTS forms.result_failures (
      form_id UUID PRIMARY KEY REFERENCES forms.forms(id) ON DELETE CASCADE,
      failed_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();

  await sql`CREATE INDEX IF NOT EXISTS forms_forms_open_due_idx ON forms.forms (due_at) WHERE status = 'open'`.simple();
  await sql`CREATE INDEX IF NOT EXISTS forms_forms_closed_idx ON forms.forms (id) WHERE status = 'closed'`.simple();
  await sql`CREATE INDEX IF NOT EXISTS forms_forms_updated_idx ON forms.forms (updated_at DESC, id)`.simple();
  await sql`CREATE INDEX IF NOT EXISTS forms_form_access_access_idx ON forms.form_access (access_id)`.simple();
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS forms_share_links_active_idx
    ON forms.share_links (form_id) WHERE revoked_at IS NULL
  `.simple();
  await sql`CREATE INDEX IF NOT EXISTS forms_responses_form_idx ON forms.responses (form_id, submitted_at, id)`.simple();
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS forms_responses_tracked_user_idx
    ON forms.responses (form_id, user_id) WHERE user_id IS NOT NULL
  `.simple();
  await sql`CREATE INDEX IF NOT EXISTS forms_responses_user_idx ON forms.responses (user_id) WHERE user_id IS NOT NULL`.simple();
};
