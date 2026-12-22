import { lazySync, sql } from "@k2b/cloud";
import { logger, notifications, startRuntimeInterval } from "@k2b/cloud/services";
import { z } from "zod";
import { app } from "../config";
import { formRepository } from "../data/forms";
import { resultRepository } from "../data/results";
import { evaluateForm } from "./evaluate";

const log = logger("forms:lifecycle");

export const LIFECYCLE_INTERVAL_MS = 60_000;
/** Expired forms closed per tick. */
export const CLOSE_BATCH = 100;
/** Pending forms read per page when handing them to the results job. */
export const SUBMIT_BATCH = 200;
/** Upper bound of pages per tick. Each tick starts again at the first ID; done and failed forms drop out of the scan. */
export const SUBMIT_PAGES = 25;
/** Results jobs one process runs at the same time; each holds its form's row lock while it evaluates. */
export const RESULTS_CONCURRENCY = 2;

/**
 * Retries spread over about four hours, so an outage of Core or the database at a due date
 * does not lose the notification. Work is kept for a day: a job older than that is dropped,
 * and the scan hands the form over again, because the database holds the state.
 */
export const RESULTS_DELIVERY = {
  ackWaitMs: 120_000,
  maxAttempts: 8,
  backoffMs: [30_000, 120_000, 600_000, 1_800_000, 3_600_000, 3_600_000, 3_600_000],
};

const ResultsJobInputSchema = z.object({ formId: z.string().uuid() }).strict();
export type ResultsJobInput = z.infer<typeof ResultsJobInputSchema>;

/** Evaluates one closed form and announces its results; keyed per form, at most one queued or running. */
const resultsJob = lazySync((sync) =>
  sync.job<ResultsJobInput>({
    id: "forms:results",
    delivery: RESULTS_DELIVERY,
    retention: { maxAgeMs: 24 * 3_600_000, maxBytes: 16 * 1024 * 1024 },
  }),
);

type ResultsJob = ReturnType<typeof resultsJob>;
type ResultsJobHandler = Parameters<ResultsJob["process"]>[1];
type ResultsJobContext = Parameters<ResultsJobHandler>[0];
type ResultsJobFailure = NonNullable<Parameters<ResultsJob["process"]>[0]["onError"]>;

export const resultsJobKey = (formId: string) => `form:${formId}`;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A payload that can never succeed; it goes to the dead letters without retries. */
class InvalidResultsJob extends Error {
  override name = "InvalidResultsJob";
}

/** Closes open forms whose due date passed; their evaluations become outdated. */
export const closeExpired = async (): Promise<number> =>
  sql.begin(async (tx) => {
    const ids = await formRepository.lockExpired(CLOSE_BATCH, tx);
    if (ids.length === 0) return 0;
    await formRepository.closeMany(ids, tx);
    await resultRepository.markManyStale(ids, tx);
    return ids.length;
  });

/**
 * Hands every closed form with pending results work to the job. Coalescing joins a form that
 * is already queued, running or waiting for a retry, so repeating this each tick is harmless.
 */
export const submitPending = async (signal: AbortSignal): Promise<{ accepted: number; duplicates: number }> => {
  let after: string | null = null;
  let accepted = 0;
  let duplicates = 0;
  for (let page = 0; page < SUBMIT_PAGES && !signal.aborted; page++) {
    const ids = await resultRepository.pendingWork({ after, limit: SUBMIT_BATCH });
    if (ids.length === 0) break;
    const receipt = await resultsJob().submitMany(
      ids.map((formId) => ({ key: resultsJobKey(formId), input: { formId }, coalesce: true })),
      { signal },
    );
    accepted += receipt.accepted;
    duplicates += receipt.duplicates;
    if (ids.length < SUBMIT_BATCH) break;
    after = ids[ids.length - 1]!;
  }
  return { accepted, duplicates };
};

/** Stores the evaluation of a closed form unless a current one exists. The form row stays locked meanwhile. */
const evaluateClosed = async (formId: string, signal: AbortSignal): Promise<void> =>
  sql.begin(async (tx) => {
    if (!(await formRepository.lock(formId, tx))) return;
    // Read after the lock: a close, reopen or save that held it is visible now.
    const form = await formRepository.get(formId, tx);
    if (!form || form.status !== "closed" || form.publishedVersion === null) return;
    const stored = await resultRepository.get(formId, tx);
    if (stored && !stored.stale) return;
    const computed = await evaluateForm(formId, tx, signal);
    // A closed, published form always has a version; without one its data is inconsistent.
    if (!computed) throw new Error("Closed form has no published version");
    await resultRepository.save({ formId, version: computed.version, summary: computed.summary }, tx);
  });

/**
 * Announces the stored evaluation after its commit. The idempotency key names the evaluation,
 * so a retried send is not delivered twice; a newer evaluation of a reopened form is announced
 * again. Without a creator, with notifications off, or when the creator may no longer read the
 * form, it is only marked as done: the message names the form and its response count.
 */
const announce = async (formId: string): Promise<void> => {
  const pending = await resultRepository.pendingNotification(formId);
  if (!pending) return;
  const enabled = await app.settings.get("forms.results_notifications_enabled").catch(() => true);
  // Checked right before the send; a failed check fails the run, which is tried again.
  if (enabled && pending.createdBy && (await formRepository.userPermission(formId, pending.createdBy)) !== "none") {
    await notifications.send(app.notifications.resultsReady, {
      recipient: { userId: pending.createdBy },
      data: { formId: pending.formId, title: pending.title, responses: pending.responses },
      idempotencyKey: `results-ready:${pending.formId}:${pending.computedAt}`,
      locale: pending.locale,
    });
  }
  await resultRepository.markNotified(pending.formId, pending.computedAt);
};

/** One run of the results job: evaluate if needed, then announce. Both steps are idempotent. */
export const processResults: ResultsJobHandler = async (context: ResultsJobContext) => {
  const input = ResultsJobInputSchema.safeParse(context.input);
  if (!input.success) throw new InvalidResultsJob("Results job input is not a form ID");
  await evaluateClosed(input.data.formId, context.signal);
  await announce(input.data.formId);
};

/**
 * Retries with the configured back-off. Before the last attempt ends in the dead letters, the
 * form is marked as failed, so the scan stops handing it over until it is closed or reopened.
 */
export const onResultsError: ResultsJobFailure = async ({ context, error }) => {
  const input = ResultsJobInputSchema.safeParse(context.input);
  if (error instanceof InvalidResultsJob || !input.success) {
    log.error("Results job input refused", { key: context.key, error: error.message });
    return { action: "dead_letter", reason: "invalid input" };
  }
  const formId = input.data.formId;
  if (context.attempt < RESULTS_DELIVERY.maxAttempts) {
    log.warn("Results job failed; retrying", { formId, attempt: context.attempt, error: error.message });
    return { action: "retry" };
  }
  log.error("Results job failed for good", { formId, attempt: context.attempt, error: error.message });
  try {
    await resultRepository.recordFailure(formId);
  } catch (recordError) {
    log.error("Could not record a results failure", { formId, error: message(recordError) });
  }
  return { action: "dead_letter", reason: "results failed after retries" };
};

/** Runs one stage; its failure is logged and does not stop the stage after it. */
const stage = async <T,>(name: string, run: () => Promise<T>): Promise<T | null> => {
  try {
    return await run();
  } catch (error) {
    log.error("Form lifecycle stage failed", { stage: name, error: message(error) });
    return null;
  }
};

/** One tick: close expired forms, then hand pending results work to the job. */
export const runLifecycle = async (signal: AbortSignal): Promise<void> => {
  const closed = await stage("close", closeExpired);
  const submitted = await stage("submit", () => submitPending(signal));
  if (closed || submitted?.accepted) log.info("Form lifecycle tick", { closed, submitted: submitted?.accepted });
};

/**
 * Starts the results worker, then the periodic scan; every process may run both. Row locks
 * keep closing apart, and the job key keeps one run per form across processes.
 */
export const startLifecycle = async (): Promise<{ stop(): Promise<void> }> => {
  const worker = await resultsJob().process({ concurrency: RESULTS_CONCURRENCY, onError: onResultsError }, processResults);
  const interval = startRuntimeInterval({
    intervalMs: LIFECYCLE_INTERVAL_MS,
    run: runLifecycle,
    onError: (error) => log.error("Form lifecycle tick failed", { error: message(error) }),
  });
  return {
    stop: async () => {
      await interval.stop();
      worker.stop();
      await worker.drain();
    },
  };
};
