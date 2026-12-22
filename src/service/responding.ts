import { sql } from "@k2b/cloud";
import { err, fail, ok, type Result } from "@k2b/cloud/server";
import { isUniqueViolation, logger } from "@k2b/cloud/services";
import { app } from "../config";
import type { PublicForm, SubmitResult } from "../contracts";
import { formRepository, versionRepository, type SqlClient, type StoredForm } from "../data/forms";
import { linkRepository } from "../data/links";
import { responseRepository } from "../data/responses";
import { upcastDefinition, validateAnswers, type FormDefinition } from "../domain/definition";
import { formErrors, Rollback } from "./errors";
import { hashShareToken, isShareToken } from "./tokens";

/**
 * The respondent side. Its authority is the share token, not a Cloud grant: a
 * valid, unrevoked token admits reading the published form and answering it,
 * nothing else.
 *
 * Who answers: `respondent` is the signed-in user, if any. An anonymous form
 * never reads it, so no identity reaches its responses even when the person is
 * signed in; a tracked form requires it.
 */
export type Respondent = { userId: string } | null;

const log = logger("forms:responding");

const accepting = (form: StoredForm, now = Date.now()) => form.status === "open" && form.dueAt !== null && Date.parse(form.dueAt) > now;

/** Default limit while the settings are unreachable, as the declared setting's default. */
const DEFAULT_RESPONSE_LIMIT = 10_000;
const responseLimit = async (): Promise<number> => {
  try {
    const value = await app.settings.get("forms.max_responses_per_form");
    return typeof value === "number" && value > 0 ? value : DEFAULT_RESPONSE_LIMIT;
  } catch {
    return DEFAULT_RESPONSE_LIMIT;
  }
};

/** The published form a token opens; drafts and revoked links open nothing. */
const openByToken = async (
  token: string,
  db: SqlClient,
  options: { lock?: boolean } = {},
): Promise<{ form: StoredForm; version: number; definition: FormDefinition } | null> => {
  if (!isShareToken(token)) return null;
  const formId = await linkRepository.formIdForHash(hashShareToken(token), db);
  if (!formId) return null;
  if (options.lock && !(await formRepository.lock(formId, db))) return null;
  const form = await formRepository.get(formId, db);
  if (!form || form.publishedVersion === null) return null;
  const latest = await versionRepository.latest(formId, db);
  if (!latest) return null;
  return { form, version: latest.version, definition: upcastDefinition(latest.definition) };
};

const notFound = () => fail(err.notFound("Form"));

export const readPublic = async (input: { token: string; respondent: Respondent }): Promise<Result<PublicForm>> => {
  try {
    const opened = await openByToken(input.token, sql);
    if (!opened) return notFound();
    const { form, definition } = opened;
    const tracked = form.responseMode === "tracked";
    const own = tracked && input.respondent ? await responseRepository.ownTracked(form.id, input.respondent.userId) : null;
    return ok({
      title: form.title,
      description: form.description,
      responseMode: form.responseMode,
      dueAt: form.dueAt,
      accepting: accepting(form),
      definition,
      // An anonymous form does not say whether the visitor is signed in: it never uses it.
      signedIn: tracked && input.respondent !== null,
      own: own ? { answers: own.answers, submittedAt: own.submittedAt, updatedAt: own.updatedAt } : null,
    });
  } catch (error) {
    log.error("Could not open a shared form", { error: error instanceof Error ? error.message : String(error) });
    return fail(err.internal("Form could not be loaded"));
  }
};

/**
 * Checks the form under its row lock, validates the answers against the newest
 * version and lets `write` store them in the same transaction.
 */
const respond = async (
  input: { token: string; answers: unknown; respondent: Respondent },
  write: (opened: { form: StoredForm; version: number; userId: string | null }, answers: Record<string, unknown>, tx: SqlClient) => Promise<SubmitResult>,
): Promise<Result<SubmitResult>> => {
  try {
    return await sql.begin(async (tx): Promise<Result<SubmitResult>> => {
      const opened = await openByToken(input.token, tx, { lock: true });
      if (!opened) return notFound();
      const { form, version, definition } = opened;
      const userId = form.responseMode === "tracked" ? (input.respondent?.userId ?? null) : null;
      // A tracked form answers 401 before anything is written, so a renewed session can send again.
      if (form.responseMode === "tracked" && !userId) return fail(err.unauthenticated());
      if (!accepting(form)) return fail(formErrors.notAccepting());
      const checked = validateAnswers(definition, input.answers);
      if (!checked.ok) return checked;
      if (Object.keys(checked.data.errors).length > 0) return fail(formErrors.invalidAnswers(checked.data.errors));
      return ok(await write({ form, version, userId }, checked.data.answers, tx));
    });
  } catch (error) {
    if (error instanceof Rollback) return fail(error.error);
    if (isUniqueViolation(error)) return fail(formErrors.alreadyResponded());
    log.error("Could not store a response", { error: error instanceof Error ? error.message : String(error) });
    return fail(err.internal("Response could not be saved"));
  }
};

export const submit = async (input: { token: string; answers: unknown; respondent: Respondent }): Promise<Result<SubmitResult>> => {
  const limit = await responseLimit();
  return respond(input, async ({ form, version, userId }, answers, tx) => {
    // Counted under the form's row lock, so concurrent submissions cannot pass the limit together.
    if ((await responseRepository.count(form.id, tx)) >= limit) throw new Rollback(formErrors.responseLimit());
    const stored = await responseRepository.insert({ formId: form.id, version, mode: form.responseMode, userId, answers }, tx);
    return { submittedAt: stored.submittedAt, editable: form.responseMode === "tracked" };
  });
};

/** A tracked respondent changes their own response until the due date. */
export const updateOwn = (input: { token: string; answers: unknown; respondent: Respondent }): Promise<Result<SubmitResult>> =>
  respond(input, async ({ form, version, userId }, answers, tx) => {
    if (form.responseMode !== "tracked" || !userId) throw new Rollback(formErrors.notTracked());
    const stored = await responseRepository.updateOwnTracked({ formId: form.id, userId, version, answers }, tx);
    if (!stored) throw new Rollback({ code: "NOT_FOUND", message: "Response not found", status: 404 });
    return { submittedAt: stored.submittedAt, editable: true };
  });

export const respondingService = { readPublic, submit, updateOwn };
