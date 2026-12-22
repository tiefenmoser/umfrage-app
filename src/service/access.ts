import { sql } from "@k2b/cloud";
import {
  AccessMutationBusyError,
  authorizedId,
  createAccess,
  deleteAccess,
  ensureManagerRemains,
  err,
  fail,
  getAccess,
  lockAccessMutationAuthority,
  ok,
  resolveDisplayNames,
  updateAccess,
  type AccessEntry,
  type PermissionLevel,
  type Principal,
  type ResourceAccessAdapter,
  type Result,
} from "@k2b/cloud/server";
import { audit, logger } from "@k2b/cloud/services";
import { formRepository } from "../data/forms";
import { auditIdentity } from "./audit";
import { transactionPermissions, type SqlExecutor, type FormContext } from "./context";
import { formRule, type FormProof } from "./rules";

const log = logger("forms:access");

type ServiceAccountKind = NonNullable<AccessEntry["serviceAccountKind"]>;

/** Junction rows read on `db`; a grant change reads them in its own transaction. */
const readFormAccess = async (formId: string, db: SqlExecutor): Promise<AccessEntry[]> => {
  const rows = await db<{ access_id: string }[]>`
    SELECT access_id FROM forms.form_access
    WHERE form_id = ${formId}::uuid
    ORDER BY access_id
  `;
  const entries = await Promise.all(rows.map((row) => getAccess({ id: row.access_id }, db)));
  return entries.filter((entry): entry is AccessEntry => entry !== null);
};

/** Entries with the service-account kind that decides whether an `admin` entry manages the form. */
const readManagerCandidates = async (formId: string, db: SqlExecutor): Promise<AccessEntry[]> => {
  const [entries, kinds] = await Promise.all([
    readFormAccess(formId, db),
    db<{ id: string; kind: ServiceAccountKind }[]>`
      SELECT a.id, account.kind
      FROM forms.form_access ta
      JOIN auth.access a ON a.id = ta.access_id
      JOIN auth.service_accounts account ON account.id = a.service_account_id
      WHERE ta.form_id = ${formId}::uuid
    `,
  ]);
  const kindById = new Map(kinds.map((row) => [row.id, row.kind]));
  return entries.map((entry) => {
    const kind = kindById.get(entry.id);
    return kind ? { ...entry, serviceAccountKind: kind } : entry;
  });
};

const linkFormAccess = async (formId: string, accessId: string, db: SqlExecutor): Promise<Result<void>> => {
  const result = await db`
    INSERT INTO forms.form_access (form_id, access_id)
    VALUES (${formId}::uuid, ${accessId}::uuid)
    ON CONFLICT DO NOTHING
  `;
  return result.count > 0 ? ok() : fail(err.conflict("Form access already exists"));
};

const unlinkFormAccess = async (formId: string, accessId: string, db: SqlExecutor): Promise<Result<void>> => {
  const result = await db`
    DELETE FROM forms.form_access
    WHERE form_id = ${formId}::uuid AND access_id = ${accessId}::uuid
  `;
  return result.count > 0 ? ok() : fail(err.notFound("Form access"));
};

export const formAccess: ResourceAccessAdapter = {
  list: async (formId) => resolveDisplayNames(await readFormAccess(formId, sql)),
  add: (formId, accessId) => linkFormAccess(formId, accessId, sql),
  remove: (formId, accessId) => unlinkFormAccess(formId, accessId, sql),
  count: async (formId) => {
    const [row] = await sql<{ count: number }[]>`
      SELECT COUNT(*)::int AS count FROM forms.form_access
      WHERE form_id = ${formId}::uuid
    `;
    return row?.count ?? 0;
  },
};

const samePrincipal = (left: Principal, right: Principal): boolean => {
  if (left.type !== right.type) return false;
  if (left.type === "user" && right.type === "user") return left.userId === right.userId;
  if (left.type === "group" && right.type === "group") return left.groupId === right.groupId;
  if (left.type === "service_account" && right.type === "service_account") {
    return left.serviceAccountId === right.serviceAccountId;
  }
  return left.type === "authenticated" || left.type === "public";
};

type AccessInput = { formId: string; ctx: FormContext; requestId?: string | null; locale?: string | null };

/**
 * One grant change: lock the caller's authority, then the form, require admin
 * in the same transaction, and change the grants through the admin proof.
 * Every attempt is audited.
 */
const mutateAccess = async <T>(
  input: AccessInput & { action: "grant" | "update" | "revoke"; lock: { principal?: Principal; accessId?: string } },
  mutation: (target: FormProof<"admin">, tx: SqlExecutor) => Promise<Result<T>>,
): Promise<Result<T>> => {
  const { accessSubject } = input.ctx.authority;
  const params = {
    ...auditIdentity(input.ctx),
    action: `forms.form.permission.${input.action}`,
    target: { type: "form", id: input.formId },
    requestId: input.requestId,
  };
  try {
    const result = await sql.begin(async (tx) => {
      const record = (result: Result<T>) => audit.recordResult({ ...params, result, db: tx });
      if (!(await lockAccessMutationAuthority({ subject: accessSubject, ...input.lock }, tx))) {
        return record(fail(err.forbidden("Access denied")));
      }
      if (!(await formRepository.lock(input.formId, tx))) return record(fail(err.notFound("Form")));
      const allowed = await transactionPermissions(input.ctx, tx).require(formRule, input.formId, "admin");
      if (!allowed.ok) return record(fail(allowed.error));
      const outcome = await mutation(allowed.data, tx);
      return record(outcome);
    });
    return result;
  } catch (error) {
    if (error instanceof AccessMutationBusyError) return fail({ code: "CONFLICT", message: error.message, status: 409 });
    log.error("Form access mutation failed", {
      formId: input.formId,
      action: input.action,
      error: error instanceof Error ? error.message : String(error),
    });
    return fail(err.internal("Form access could not be updated"));
  }
};

export const list = async (input: AccessInput): Promise<Result<AccessEntry[]>> => {
  try {
    const allowed = await input.ctx.permissions.require(formRule, input.formId, "read");
    if (!allowed.ok) return allowed;
    return ok(await resolveDisplayNames(await readFormAccess(authorizedId(allowed.data, formRule, "read"), sql)));
  } catch (error) {
    log.error("Form access could not be read", {
      formId: input.formId,
      error: error instanceof Error ? error.message : String(error),
    });
    return fail(err.internal("Form access could not be read"));
  }
};

export const grant = async (input: AccessInput & { principal: Principal; permission: PermissionLevel }): Promise<Result<AccessEntry>> => {
  const created = await mutateAccess(
    { ...input, action: "grant", lock: { principal: input.principal } },
    async (target, tx): Promise<Result<AccessEntry>> => {
      const formId = authorizedId(target, formRule, "admin");
      const current = await readFormAccess(formId, tx);
      if (current.some((entry) => samePrincipal(entry.principal, input.principal))) {
        return fail(err.conflict("Principal already has access"));
      }
      const access = await createAccess({ principal: input.principal, permission: input.permission }, tx);
      if (!access.ok) return access;
      const linked = await linkFormAccess(formId, access.data.id, tx);
      if (!linked.ok) {
        await deleteAccess({ id: access.data.id }, tx);
        return linked;
      }
      const entry = await getAccess({ id: access.data.id }, tx);
      return entry ? ok(entry) : fail(err.internal("Created access entry could not be read"));
    },
  );
  if (!created.ok) return created;
  // Display names come from the directory, after the commit.
  const [resolved] = await resolveDisplayNames([created.data]);
  return ok(resolved ?? created.data);
};

export const update = (input: AccessInput & { accessId: string; permission: PermissionLevel }): Promise<Result<void>> =>
  mutateAccess({ ...input, action: "update", lock: { accessId: input.accessId } }, async (target, tx) => {
    const before = await readManagerCandidates(authorizedId(target, formRule, "admin"), tx);
    if (!before.some((entry) => entry.id === input.accessId)) return fail(err.notFound("Form access"));
    const after = before.map((entry) => (entry.id === input.accessId ? { ...entry, permission: input.permission } : entry));
    const guarded = ensureManagerRemains({ before, after, locale: input.locale });
    if (!guarded.ok) return guarded;
    return updateAccess({ id: input.accessId, permission: input.permission }, tx);
  });

export const revoke = (input: AccessInput & { accessId: string }): Promise<Result<void>> =>
  mutateAccess({ ...input, action: "revoke", lock: { accessId: input.accessId } }, async (target, tx) => {
    const before = await readManagerCandidates(authorizedId(target, formRule, "admin"), tx);
    if (!before.some((entry) => entry.id === input.accessId)) return fail(err.notFound("Form access"));
    const after = before.filter((entry) => entry.id !== input.accessId);
    const guarded = ensureManagerRemains({ before, after, locale: input.locale });
    if (!guarded.ok) return guarded;
    return deleteAccess({ id: input.accessId }, tx);
  });

export const formAccessService = { list, grant, update, revoke };
