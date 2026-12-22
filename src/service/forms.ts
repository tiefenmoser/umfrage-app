import { sql } from "@k2b/cloud";
import { actorCredentialScopeCeiling, authorizedId, createAccess, deleteAccess, err, fail, ok, type PermissionLevel, type Result } from "@k2b/cloud/server";
import { encryptSecret, logger } from "@k2b/cloud/services";
import type { CreateForm, FormDetail, FormListQuery, FormListResponse, UpdateForm, VisibleForm } from "../contracts";
import { formRepository, versionRepository, type StoredForm } from "../data/forms";
import { linkRepository } from "../data/links";
import { resultRepository } from "../data/results";
import { definitionTooLarge, emptyDefinition, publishIssues, upcastDefinition, type FormDefinition } from "../domain/definition";
import {
  actorUserId,
  atLeast,
  FORMS_SCOPE_APP,
  lowerPermission,
  requestCollectionScope,
  transactionPermissions,
  type FormContext,
  type SqlExecutor,
} from "./context";
import { formErrors, Rollback } from "./errors";
import { formRule, type FormProof } from "./rules";
import { hashShareToken, newShareToken } from "./tokens";

const log = logger("forms");

type Level = "write" | "admin";
type Visible = Exclude<PermissionLevel, "none">;

const message = (error: unknown) => (error instanceof Error ? error.message : "Unknown error");

const readAuthorized = (target: FormProof<"read">, db: SqlExecutor = sql) => formRepository.get(authorizedId(target, formRule, "read"), db);

const isFuture = (iso: string, now = Date.now()) => Date.parse(iso) > now;

const sameDefinition = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Creates the first share link of a form inside the publishing transaction. */
const ensureShareLink = async (formId: string, createdBy: string | null, tx: SqlExecutor): Promise<void> => {
  if (await linkRepository.active(formId, tx)) return;
  const token = newShareToken();
  await linkRepository.insert({ formId, tokenHash: hashShareToken(token), tokenEncrypted: await encryptSecret(token), createdBy }, tx);
};

/**
 * Locks the form, requires `minimum` in the same transaction and lets `change`
 * write through the proof. A stale `expectedUpdatedAt` is a conflict, so two
 * editors never overwrite each other unseen. `change` throws `Rollback` to undo
 * its writes with a domain failure.
 */
const writeForm = async <L extends Level>(
  input: { id: string; expectedUpdatedAt?: string; ctx: FormContext; minimum: L },
  change: (before: StoredForm, target: FormProof<L>, tx: SqlExecutor) => Promise<void>,
): Promise<Result<void>> => {
  try {
    return await sql.begin(async (tx): Promise<Result<void>> => {
      if (!(await formRepository.lock(input.id, tx))) return fail(err.notFound("Form"));
      const allowed = await transactionPermissions(input.ctx, tx).require(formRule, input.id, input.minimum);
      if (!allowed.ok) return allowed;
      const before = await formRepository.get(authorizedId(allowed.data as FormProof<"read">, formRule, "read"), tx);
      if (!before) return fail(err.notFound("Form"));
      if (input.expectedUpdatedAt !== undefined && before.updatedAt !== input.expectedUpdatedAt) return fail(formErrors.changed());
      await change(before, allowed.data as FormProof<L>, tx);
      return ok();
    });
  } catch (error) {
    if (error instanceof Rollback) return fail(error.error);
    throw error;
  }
};

/** Runs a write and answers with the form as it is now. */
const writeAndRead = async <L extends Level>(
  input: { id: string; expectedUpdatedAt?: string; ctx: FormContext; minimum: L },
  change: (before: StoredForm, target: FormProof<L>, tx: SqlExecutor) => Promise<void>,
  what: string,
): Promise<Result<FormDetail>> => {
  try {
    const written = await writeForm(input, change);
    if (!written.ok) return written;
    return read({ id: input.id, ctx: input.ctx });
  } catch (error) {
    log.error(`Could not ${what} form`, { formId: input.id, error: message(error) });
    return fail(err.internal("Form could not be updated"));
  }
};

/** A new form has no grants to check yet: it needs a user who will manage it, and a credential that may write. */
export const create = async (input: { data: CreateForm; ctx: FormContext; locale: string }): Promise<Result<VisibleForm>> => {
  const userId = actorUserId(input.ctx);
  const ceiling = actorCredentialScopeCeiling(input.ctx.authority, FORMS_SCOPE_APP);
  if (!userId || !atLeast(ceiling, "write")) return fail(err.forbidden("Access denied"));
  try {
    const form = await sql.begin(async (tx) => {
      const created = await formRepository.create(
        {
          title: input.data.title,
          description: input.data.description,
          responseMode: input.data.responseMode,
          kind: input.data.kind,
          draft: emptyDefinition(input.data.kind),
          locale: input.locale,
          createdBy: userId,
        },
        tx,
      );
      const access = await createAccess({ principal: { type: "user", userId }, permission: "admin" }, tx);
      if (!access.ok) throw new Error(access.error.message);
      await tx`INSERT INTO forms.form_access (form_id, access_id) VALUES (${created.id}::uuid, ${access.data.id}::uuid)`;
      return created;
    });
    return ok({ ...form, permission: lowerPermission("admin", ceiling) as Visible });
  } catch (error) {
    log.error("Could not create form", { error: message(error) });
    return fail(err.internal("Form could not be created"));
  }
};

/** A list has no single resource: its access predicate, binding and limit run in SQL; the ceiling lowers each row. */
export const list = async (input: FormListQuery & { ctx: FormContext }): Promise<Result<FormListResponse>> => {
  const scope = requestCollectionScope(input.ctx);
  if (!scope.ok) return scope;
  try {
    const { ctx: _ctx, ...query } = input;
    const snapshot = await formRepository.list({ ...query, accessSubject: scope.data.accessSubject, boundFormId: scope.data.boundFormId });
    return ok({
      total: snapshot.total,
      items: snapshot.items.map((form) => ({ ...form, permission: lowerPermission(form.permission, scope.data.ceiling) as Visible })),
    });
  } catch (error) {
    log.error("Could not list forms", { error: message(error) });
    return fail(err.internal("Forms could not be loaded"));
  }
};

export const read = async (input: { id: string; ctx: FormContext }): Promise<Result<FormDetail>> => {
  try {
    const allowed = await input.ctx.permissions.require(formRule, input.id, "read");
    if (!allowed.ok) return allowed;
    const form = await readAuthorized(allowed.data);
    if (!form) return fail(err.notFound("Form"));
    const latest = await versionRepository.latest(form.id);
    // Presentation only; the proof above admitted the read.
    const permission = (await input.ctx.permissions.level(formRule, input.id)) as Visible;
    const { draft, locale: _locale, ...visible } = form;
    const published = latest ? upcastDefinition(latest.definition) : null;
    return ok({
      ...visible,
      permission,
      draft: upcastDefinition(draft),
      unpublishedChanges: published !== null && !sameDefinition(published, upcastDefinition(draft)),
      publishedTypes: Object.fromEntries((published?.questions ?? []).map((question) => [question.id, question.type])),
    });
  } catch (error) {
    log.error("Could not read form", { formId: input.id, error: message(error) });
    return fail(err.internal("Form could not be read"));
  }
};

export const update = (input: UpdateForm & { id: string; ctx: FormContext }): Promise<Result<FormDetail>> =>
  writeAndRead(
    { id: input.id, expectedUpdatedAt: input.expectedUpdatedAt, ctx: input.ctx, minimum: "write" },
    async (before, target, tx) => {
      // Whoever opened the published form was told how it answers, so that stays true until they send.
      if (input.responseMode !== undefined && input.responseMode !== before.responseMode && before.publishedVersion !== null) {
        throw new Rollback(formErrors.modeLocked());
      }
      if (input.dueAt !== undefined) {
        // A closed form changes its due date only by reopening; an open one always keeps one in the future.
        if (before.status === "closed") throw new Rollback(formErrors.wrongStatus());
        if (input.dueAt === null && before.status === "open") throw new Rollback(formErrors.dueDateRequired());
        if (input.dueAt !== null && !isFuture(input.dueAt)) throw new Rollback(formErrors.dueDatePast());
      }
      await formRepository.update(
        {
          id: authorizedId(target, formRule, "write"),
          title: input.title,
          description: input.description,
          responseMode: input.responseMode,
          dueAt: input.dueAt === undefined ? undefined : input.dueAt === null ? null : new Date(input.dueAt).toISOString(),
        },
        tx,
      );
    },
    "update",
  );

export const saveDraft = (input: { id: string; definition: FormDefinition; expectedUpdatedAt: string; ctx: FormContext }) =>
  writeAndRead(
    { id: input.id, expectedUpdatedAt: input.expectedUpdatedAt, ctx: input.ctx, minimum: "write" },
    async (before, target, tx) => {
      if (input.definition.kind !== before.kind) throw new Rollback(formErrors.kindMismatch());
      if (definitionTooLarge(input.definition)) throw new Rollback(formErrors.definitionTooLarge());
      await formRepository.saveDraft(authorizedId(target, formRule, "write"), input.definition, tx);
    },
    "save draft of",
  );

/**
 * Freezes the draft as the next version and opens the form. Publishing an open
 * form again releases its edits; questions that already have answers keep their type.
 */
export const publish = (input: { id: string; expectedUpdatedAt: string; ctx: FormContext; userId: string | null }) =>
  writeAndRead(
    { id: input.id, expectedUpdatedAt: input.expectedUpdatedAt, ctx: input.ctx, minimum: "write" },
    async (before, target, tx) => {
      if (before.status === "closed") throw new Rollback(formErrors.wrongStatus());
      if (!before.dueAt) throw new Rollback(formErrors.dueDateRequired());
      if (!isFuture(before.dueAt)) throw new Rollback(formErrors.dueDatePast());
      const id = authorizedId(target, formRule, "write");
      const draft = upcastDefinition(before.draft);
      const latest = await versionRepository.latest(id, tx);
      const issues = publishIssues(draft, latest ? upcastDefinition(latest.definition) : null);
      if (issues.length > 0) throw new Rollback(formErrors.notPublishable(issues));
      const version = await versionRepository.insert(id, draft, tx);
      await formRepository.setStatus({ id, status: "open", publishedVersion: version }, tx);
      await ensureShareLink(id, input.userId, tx);
    },
    "publish",
  );

/** Closes before the due date; the next scan hands it to the results job like an expired form. */
export const close = (input: { id: string; expectedUpdatedAt: string; ctx: FormContext }) =>
  writeAndRead(
    { id: input.id, expectedUpdatedAt: input.expectedUpdatedAt, ctx: input.ctx, minimum: "write" },
    async (before, target, tx) => {
      if (before.status !== "open") throw new Rollback(formErrors.wrongStatus());
      const id = authorizedId(target, formRule, "write");
      await formRepository.setStatus({ id, status: "closed" }, tx);
      await resultRepository.markStale(id, tx);
    },
    "close",
  );

/** Accepts responses again until a new due date; the last evaluation becomes outdated. */
export const reopen = (input: { id: string; dueAt: string; expectedUpdatedAt: string; ctx: FormContext }) =>
  writeAndRead(
    { id: input.id, expectedUpdatedAt: input.expectedUpdatedAt, ctx: input.ctx, minimum: "write" },
    async (before, target, tx) => {
      if (before.status !== "closed") throw new Rollback(formErrors.wrongStatus());
      if (!isFuture(input.dueAt)) throw new Rollback(formErrors.dueDatePast());
      const id = authorizedId(target, formRule, "write");
      await formRepository.setStatus({ id, status: "open", dueAt: new Date(input.dueAt).toISOString() }, tx);
      await resultRepository.markStale(id, tx);
    },
    "reopen",
  );

/** Deletes the form with its versions, links, responses and results. */
export const remove = async (input: { id: string; ctx: FormContext }): Promise<Result<void>> => {
  try {
    return await writeForm({ id: input.id, ctx: input.ctx, minimum: "admin" }, async (_before, target, tx) => {
      const id = authorizedId(target, formRule, "admin");
      // The grants are platform entries; the junction rows alone would leave them behind.
      const grants = await tx<{ access_id: string }[]>`SELECT access_id FROM forms.form_access WHERE form_id = ${id}::uuid`;
      await formRepository.remove(id, tx);
      for (const grant of grants) {
        const removed = await deleteAccess({ id: grant.access_id }, tx);
        if (!removed.ok) throw new Error(removed.error.message);
      }
    });
  } catch (error) {
    log.error("Could not delete form", { formId: input.id, error: message(error) });
    return fail(err.internal("Form could not be deleted"));
  }
};

export const formsService = { create, list, read, update, saveDraft, publish, close, reopen, remove };
