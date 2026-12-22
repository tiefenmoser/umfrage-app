import { sql } from "@k2b/cloud";
import { authorizedId, err, fail, ok, type Result } from "@k2b/cloud/server";
import { audit, logger } from "@k2b/cloud/services";
import type { ResponseRecord, ResponsesPage, Results } from "../contracts";
import { formRepository, versionRepository, type StoredForm } from "../data/forms";
import { decodeCursor, encodeCursor, responseRepository, type ResponseCursor, type StoredResponse } from "../data/responses";
import { resultRepository } from "../data/results";
import { upcastDefinition } from "../domain/definition";
import { FormSummarySchema } from "../domain/evaluation";
import { auditIdentity } from "./audit";
import { atLeast, type FormContext } from "./context";
import { formErrors } from "./errors";
import { evaluateForm } from "./evaluate";
import { formRule } from "./rules";

const log = logger("forms:results");

/** Rows per query while exporting. */
export const EXPORT_BATCH = 1_000;
const MAX_EXPORT_BATCHES = Math.ceil(10_000 / EXPORT_BATCH) + 1;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const closed = (form: StoredForm) => form.status === "closed";

/**
 * Who answered is shown only for tracked forms, and only when a caller who
 * manages the form asked for it. Anonymous responses never stored it.
 */
const withRespondents = async (form: StoredForm, rows: readonly StoredResponse[], identities: boolean): Promise<ResponseRecord[]> => {
  const show = identities && form.responseMode === "tracked";
  const names = show ? await responseRepository.displayNames(rows.flatMap((row) => (row.userId ? [row.userId] : []))) : new Map<string, string>();
  return rows.map((row) => ({
    id: row.id,
    version: row.version,
    submittedAt: row.submittedAt,
    updatedAt: row.updatedAt,
    respondent: show && row.userId ? { userId: row.userId, displayName: names.get(row.userId) ?? row.userId } : null,
    answers: row.answers,
  }));
};

/**
 * The evaluation of a closed form. The stored one is used while it is current;
 * otherwise (just closed, or reopened and closed again) it is computed for this
 * read without writing, and the results job stores it.
 */
export const results = async (input: { id: string; ctx: FormContext }): Promise<Result<Results>> => {
  try {
    const allowed = await input.ctx.permissions.require(formRule, input.id, "read");
    if (!allowed.ok) return allowed;
    const id = authorizedId(allowed.data, formRule, "read");
    const form = await formRepository.get(id);
    if (!form) return fail(err.notFound("Form"));
    if (!closed(form) || form.publishedVersion === null) return fail(formErrors.resultsNotReady());
    const stored = await resultRepository.get(id);
    if (stored && !stored.stale && stored.version === form.publishedVersion) {
      const latest = await versionRepository.latest(id);
      if (!latest) return fail(err.notFound("Form"));
      return ok({
        formId: id,
        version: stored.version,
        definition: upcastDefinition(latest.definition),
        summary: FormSummarySchema.parse(stored.summary),
        computedAt: stored.computedAt,
        final: true,
      });
    }
    const computed = await evaluateForm(id, sql, input.ctx.signal);
    if (!computed) return fail(err.notFound("Form"));
    return ok({
      formId: id,
      version: computed.version,
      definition: computed.definition,
      summary: computed.summary,
      computedAt: new Date().toISOString(),
      final: false,
    });
  } catch (error) {
    log.error("Could not read results", { formId: input.id, error: message(error) });
    return fail(err.internal("Results could not be loaded"));
  }
};

type NamesInput = { id: string; respondents: boolean; ctx: FormContext; requestId?: string | null };

/**
 * Names show who answered what, so every attempt to read them is audited,
 * refused ones too. This runs before anything is handed out: if the event
 * cannot be stored, the caller gets `refusal` instead of the names.
 */
const auditNames = async <T>(
  input: NamesInput,
  event: { action: "view" | "export"; metadata: Record<string, unknown>; refusal: string },
  result: Result<T>,
): Promise<Result<T>> => {
  if (!input.respondents) return result;
  try {
    const identity = auditIdentity(input.ctx);
    return await audit.recordResult({
      action: `forms.form.respondents.${event.action}`,
      actor: identity.actor,
      metadata: { ...identity.metadata, ...event.metadata },
      target: { type: "form", id: input.id },
      requestId: input.requestId,
      result,
    });
  } catch (error) {
    log.error("Access to names could not be audited", { formId: input.id, action: event.action, error: message(error) });
    return fail(err.internal(event.refusal));
  }
};

type ResponsesInput = NamesInput & { cursor?: string; limit: number };

const readResponses = async (input: ResponsesInput): Promise<Result<ResponsesPage>> => {
  try {
    const allowed = await input.ctx.permissions.require(formRule, input.id, "write");
    if (!allowed.ok) return allowed;
    const id = authorizedId(allowed.data, formRule, "write");
    const form = await formRepository.get(id);
    if (!form) return fail(err.notFound("Form"));
    if (input.respondents && !atLeast(await input.ctx.permissions.level(formRule, id), "admin")) return fail(err.forbidden("Access denied"));
    if (!closed(form)) return fail(formErrors.resultsNotReady());
    const after = input.cursor ? decodeCursor(input.cursor) : null;
    if (input.cursor && !after) return fail(err.badInput("Invalid cursor"));
    const rows = await responseRepository.page({ formId: id, after, limit: input.limit });
    const last = rows.at(-1);
    return ok({
      items: await withRespondents(form, rows, input.respondents),
      nextCursor: rows.length === input.limit && last ? encodeCursor({ submittedAt: last.submittedAt, id: last.id }) : null,
    });
  } catch (error) {
    log.error("Could not read responses", { formId: input.id, error: message(error) });
    return fail(err.internal("Responses could not be loaded"));
  }
};

/**
 * Raw responses of a closed form, oldest first, one page at a time. Names of
 * respondents need `admin` and are refused, not left out, for everyone else;
 * each page that asks for them is audited.
 */
export const responses = async (input: ResponsesInput): Promise<Result<ResponsesPage>> =>
  auditNames(
    input,
    { action: "view", metadata: { limit: input.limit, continued: Boolean(input.cursor) }, refusal: "Responses could not be loaded" },
    await readResponses(input),
  );

export type ExportStream = { filename: string; chunks: AsyncGenerator<string> };
type ExportInput = NamesInput & { responses: boolean };

/**
 * The whole form as one JSON document (`forms.export/v1`), produced in batches:
 * the form, every published version, the evaluation and, if asked for, every
 * response. Names of respondents need `admin` and are refused, not left out, for
 * everyone else. The check runs once before the first byte; admitted work may
 * finish after a later revocation.
 */
const prepareExport = async (input: ExportInput): Promise<Result<ExportStream>> => {
  try {
    const allowed = await input.ctx.permissions.require(formRule, input.id, "write");
    if (!allowed.ok) return allowed;
    const id = authorizedId(allowed.data, formRule, "write");
    const form = await formRepository.get(id);
    if (!form) return fail(err.notFound("Form"));
    if (input.respondents && !atLeast(await input.ctx.permissions.level(formRule, id), "admin")) return fail(err.forbidden("Access denied"));
    if (!closed(form)) return fail(formErrors.resultsNotReady());
    const includes = { responses: input.responses, respondents: input.responses && input.respondents && form.responseMode === "tracked" };
    const versions = await versionRepository.all(id);
    const evaluated = await results({ id, ctx: input.ctx });
    if (!evaluated.ok) return evaluated;
    const evaluation = evaluated.data;
    const signal = input.ctx.signal;

    async function* chunks(): AsyncGenerator<string> {
      const head = {
        schema: "forms.export/v1",
        exportedAt: new Date().toISOString(),
        includes,
        form: {
          id: form!.id,
          kind: form!.kind,
          title: form!.title,
          description: form!.description,
          responseMode: form!.responseMode,
          dueAt: form!.dueAt,
          closedAt: form!.closedAt,
          createdAt: form!.createdAt,
        },
        versions: versions.map((version) => ({ version: version.version, publishedAt: version.publishedAt, definition: upcastDefinition(version.definition) })),
        // Computed when the form closed; a Cloud account deleted since then may no longer appear under "responses".
        summary: { computedAt: evaluation.computedAt, final: evaluation.final, ...evaluation.summary },
      };
      const opening = JSON.stringify(head);
      if (!includes.responses) {
        yield opening;
        return;
      }
      yield `${opening.slice(0, -1)},"responses":[`;
      let after: ResponseCursor | null = null;
      let first = true;
      try {
        for (let batch = 0; batch < MAX_EXPORT_BATCHES; batch++) {
          signal?.throwIfAborted();
          const rows = await responseRepository.page({ formId: id, after, limit: EXPORT_BATCH });
          for (const record of await withRespondents(form!, rows, includes.respondents)) {
            yield `${first ? "" : ","}${JSON.stringify(record)}`;
            first = false;
          }
          if (rows.length < EXPORT_BATCH) break;
          const last = rows[rows.length - 1]!;
          after = { submittedAt: last.submittedAt, id: last.id };
        }
      } catch (error) {
        // The status is already sent: record the reason here and let the download break off.
        if (!signal?.aborted) log.error("Export broke off", { formId: id, error: message(error) });
        throw error;
      }
      yield "]}";
    }

    const slug = form.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "form";
    return ok({ filename: `${slug}-${form.id.slice(0, 8)}.json`, chunks: chunks() });
  } catch (error) {
    log.error("Could not export form", { formId: input.id, error: message(error) });
    return fail(err.internal("Form could not be exported"));
  }
};

/** An export that asks for names is audited before the first byte. */
export const exportForm = async (input: ExportInput): Promise<Result<ExportStream>> =>
  auditNames(
    input,
    { action: "export", metadata: { responses: input.responses }, refusal: "Form could not be exported" },
    await prepareExport(input),
  );

export const resultsService = { results, responses, exportForm };
