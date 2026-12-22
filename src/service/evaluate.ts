import { versionRepository, type SqlClient } from "../data/forms";
import { responseRepository, type ResponseCursor } from "../data/responses";
import { upcastDefinition, type FormDefinition } from "../domain/definition";
import { createEvaluation, type FormSummary } from "../domain/evaluation";

/** Responses read per query while evaluating. */
export const EVALUATION_BATCH = 500;
/** Upper bound of batches per evaluation: the largest response limit a form can have. */
const MAX_BATCHES = Math.ceil(10_000 / EVALUATION_BATCH) + 1;

/** Evaluates every response of a form against its newest published version, in bounded batches. */
export const evaluateForm = async (
  formId: string,
  db: SqlClient,
  signal?: AbortSignal,
): Promise<{ version: number; definition: FormDefinition; summary: FormSummary } | null> => {
  const latest = await versionRepository.latest(formId, db);
  if (!latest) return null;
  const definition = upcastDefinition(latest.definition);
  const evaluation = createEvaluation(definition);
  let after: ResponseCursor | null = null;
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    signal?.throwIfAborted();
    const rows = await responseRepository.page({ formId, after, limit: EVALUATION_BATCH }, db);
    for (const row of rows) evaluation.add(row.answers, row.submittedAt);
    if (rows.length < EVALUATION_BATCH) break;
    const last = rows[rows.length - 1]!;
    after = { submittedAt: last.submittedAt, id: last.id };
  }
  return { version: latest.version, definition, summary: evaluation.finish() };
};
