import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { FORM_ID, publishedDefinition, storedForm, USER_ID } from "./fixtures";

// `sql` binds at app.start(); transactions run on a stub, repositories are replaced per test.
const sql: unknown = Object.assign((_strings: TemplateStringsArray) => Promise.resolve([]), {
  begin: async (run: (tx: unknown) => Promise<unknown>) => run(sql),
});
const send = mock(async () => ({ id: "n", created: true, status: "queued", deliveries: [] }));

// The real job declaration runs against a fake Sync, so its configuration can be checked.
const order: string[] = [];
const declared: { config?: { id: string; delivery: { maxAttempts: number; backoffMs: number[]; ackWaitMs: number }; retention: { maxAgeMs: number } } } = {};
const worker = {
  stop: mock(() => void order.push("worker.stop")),
  drain: mock(async () => void order.push("worker.drain")),
};
const job = {
  submitMany: mock(async (jobs: Iterable<unknown>) => ({ accepted: [...jobs].length, duplicates: 0 })),
  process: mock(async (_options: unknown, _handler: unknown) => {
    order.push("process");
    return worker;
  }),
};
const fakeSync = {
  job: (config: NonNullable<typeof declared.config>) => {
    declared.config = config;
    return job;
  },
};
const interval = { stop: mock(async () => void order.push("interval.stop")) };
const startRuntimeInterval = mock((_options: unknown) => {
  order.push("interval");
  return interval;
});

const realCloud = await import("@k2b/cloud");
const realServices = await import("@k2b/cloud/services");
mock.module("@k2b/cloud", () => ({ ...realCloud, sql, lazySync: (create: (sync: unknown) => unknown) => () => create(fakeSync) }));
mock.module("@k2b/cloud/services", () => ({
  ...realServices,
  startRuntimeInterval,
  notifications: { ...realServices.notifications, send },
}));

const { versionRepository, formRepository } = await import("../src/data/forms");
const { responseRepository } = await import("../src/data/responses");
const { resultRepository } = await import("../src/data/results");
const { app } = await import("../src/config");
const { coreSettings } = await import("@k2b/cloud/services");
const { processResults, onResultsError, submitPending, runLifecycle, startLifecycle, RESULTS_DELIVERY, SUBMIT_BATCH } = await import(
  "../src/service/lifecycle"
);

type Context = Parameters<typeof processResults>[0];
const contextFor = (input: unknown, attempt = 1): Context =>
  ({
    jobId: "job-1",
    key: `form:${FORM_ID}`,
    input,
    attempt,
    failureCount: attempt - 1,
    signal: new AbortController().signal,
    heartbeat: async () => undefined,
    resubmit: () => undefined,
  }) as Context;

const COMPUTED_AT = "2026-12-21T10:00:00.000Z";
const pendingNotice = (overrides: Partial<{ createdBy: string | null }> = {}) => ({
  formId: FORM_ID,
  title: "Team survey",
  createdBy: USER_ID,
  locale: "de",
  responses: 3,
  computedAt: COMPUTED_AT,
  ...overrides,
});
const freshResult = { formId: FORM_ID, version: 1, summary: {}, responseCount: 3, computedAt: COMPUTED_AT, stale: false };

const restore: (() => void)[] = [];
const stub = <T extends object, K extends keyof T>(target: T, key: K, implementation: (...args: never[]) => unknown) => {
  const original = target[key];
  const fn = mock(implementation);
  (target as Record<K, unknown>)[key] = fn;
  restore.push(() => {
    (target as Record<K, unknown>)[key] = original;
  });
  return fn;
};

beforeEach(() => {
  stub(formRepository, "lock", async () => true);
  stub(formRepository, "get", async () => storedForm({ status: "closed", closedAt: COMPUTED_AT }));
  stub(formRepository, "lockExpired", async () => []);
  stub(formRepository, "userPermission", async () => "read");
  stub(coreSettings, "get", async () => "Europe/Berlin");
  stub(versionRepository, "latest", async () => ({ version: 1, definition: publishedDefinition }));
  stub(responseRepository, "page", async () => []);
  stub(resultRepository, "get", async () => null);
  stub(resultRepository, "pendingNotification", async () => pendingNotice());
  stub(resultRepository, "pendingWork", async () => []);
  stub(app.settings, "get", async () => true);
});
afterEach(() => {
  for (const reset of restore.splice(0).reverse()) reset();
  for (const fn of [send, job.submitMany, job.process, worker.stop, worker.drain, interval.stop, startRuntimeInterval]) fn.mockClear();
  order.length = 0;
});

describe("results job declaration", () => {
  test("keeps work and its coalescing claim longer than all retries take", async () => {
    await (await startLifecycle()).stop();
    const config = declared.config!;
    expect(config.id).toBe("forms:results");
    expect(config.delivery).toEqual(RESULTS_DELIVERY);
    const retries = config.delivery.backoffMs.slice(0, config.delivery.maxAttempts - 1).reduce((sum, delay) => sum + delay, 0);
    const runs = config.delivery.maxAttempts * config.delivery.ackWaitMs;
    expect(config.retention.maxAgeMs).toBeGreaterThan(retries + runs);
  });
});

describe("results job", () => {
  test("evaluates a closed form, stores the result and announces it once committed", async () => {
    const save = stub(resultRepository, "save", async () => freshResult);
    const marked = stub(resultRepository, "markNotified", async () => undefined);
    await processResults(contextFor({ formId: FORM_ID }));
    expect(save).toHaveBeenCalledTimes(1);
    expect((save.mock.calls[0] as unknown as [{ formId: string; version: number }])[0]).toMatchObject({ formId: FORM_ID, version: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    const [, options] = send.mock.calls[0] as unknown as [unknown, { recipient: unknown; idempotencyKey: string; locale: string }];
    expect(options.recipient).toEqual({ userId: USER_ID });
    expect(options.idempotencyKey).toBe(`results-ready:${FORM_ID}:${COMPUTED_AT}`);
    expect(options.locale).toBe("de");
    expect(marked).toHaveBeenCalledWith(FORM_ID, COMPUTED_AT);
  });

  test("a current evaluation is not computed again, its announcement still goes out", async () => {
    stub(resultRepository, "get", async () => freshResult);
    const save = stub(resultRepository, "save", async () => freshResult);
    const latest = stub(versionRepository, "latest", async () => ({ version: 1, definition: publishedDefinition }));
    stub(resultRepository, "markNotified", async () => undefined);
    await processResults(contextFor({ formId: FORM_ID }));
    expect(save).not.toHaveBeenCalled();
    expect(latest).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("a failed send is retried with the same key and without evaluating again", async () => {
    let stored: typeof freshResult | null = null;
    stub(resultRepository, "get", async () => stored);
    const save = stub(resultRepository, "save", async () => {
      stored = freshResult;
      return freshResult;
    });
    const marked = stub(resultRepository, "markNotified", async () => undefined);
    send.mockImplementationOnce(async () => {
      throw new Error("core unavailable");
    });
    await expect(processResults(contextFor({ formId: FORM_ID }))).rejects.toThrow("core unavailable");
    expect(marked).not.toHaveBeenCalled();
    await processResults(contextFor({ formId: FORM_ID }, 2));
    expect(save).toHaveBeenCalledTimes(1);
    const keys = send.mock.calls.map((call) => (call as unknown as [unknown, { idempotencyKey: string }])[1].idempotencyKey);
    expect(keys).toEqual([`results-ready:${FORM_ID}:${COMPUTED_AT}`, `results-ready:${FORM_ID}:${COMPUTED_AT}`]);
    expect(marked).toHaveBeenCalledTimes(1);
  });

  test("with notifications off or without a creator the result is only marked as announced", async () => {
    stub(resultRepository, "save", async () => freshResult);
    const marked = stub(resultRepository, "markNotified", async () => undefined);
    stub(app.settings, "get", async () => false);
    await processResults(contextFor({ formId: FORM_ID }));
    stub(app.settings, "get", async () => true);
    stub(resultRepository, "pendingNotification", async () => pendingNotice({ createdBy: null }));
    await processResults(contextFor({ formId: FORM_ID }));
    expect(send).not.toHaveBeenCalled();
    expect(marked).toHaveBeenCalledTimes(2);
  });

  test("a creator who may no longer read the form is not told about it", async () => {
    stub(resultRepository, "save", async () => freshResult);
    const marked = stub(resultRepository, "markNotified", async () => undefined);
    const permission = stub(formRepository, "userPermission", async () => "none");
    await processResults(contextFor({ formId: FORM_ID }));
    expect(permission).toHaveBeenCalledWith(FORM_ID, USER_ID);
    expect(send).not.toHaveBeenCalled();
    expect(marked).toHaveBeenCalledWith(FORM_ID, COMPUTED_AT);
  });

  test("a failed access check sends nothing and leaves the run to be retried", async () => {
    stub(resultRepository, "save", async () => freshResult);
    const marked = stub(resultRepository, "markNotified", async () => undefined);
    stub(formRepository, "userPermission", async () => {
      throw new Error("database unavailable");
    });
    await expect(processResults(contextFor({ formId: FORM_ID }))).rejects.toThrow("database unavailable");
    expect(send).not.toHaveBeenCalled();
    expect(marked).not.toHaveBeenCalled();
  });

  test("days are counted in Cloud's time zone, or in UTC while it cannot be read", async () => {
    const save = stub(resultRepository, "save", async () => freshResult);
    stub(resultRepository, "markNotified", async () => undefined);
    await processResults(contextFor({ formId: FORM_ID }));
    stub(coreSettings, "get", async () => {
      throw new Error("settings unavailable");
    });
    await processResults(contextFor({ formId: FORM_ID }));
    const zones = save.mock.calls.map((call) => (call as unknown as [{ summary: { timeZone: string } }])[0].summary.timeZone);
    expect(zones).toEqual(["Europe/Berlin", "UTC"]);
  });

  test("a form reopened or deleted before the run is left alone", async () => {
    const save = stub(resultRepository, "save", async () => freshResult);
    stub(resultRepository, "pendingNotification", async () => null);
    stub(formRepository, "get", async () => storedForm({ status: "open" }));
    await processResults(contextFor({ formId: FORM_ID }));
    stub(formRepository, "lock", async () => false);
    await processResults(contextFor({ formId: FORM_ID }));
    expect(save).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("results job failures", () => {
  test("an invalid payload goes to the dead letters at once and marks nothing", async () => {
    const recorded = stub(resultRepository, "recordFailure", async () => undefined);
    const context = contextFor({ formId: "not-a-uuid" });
    const error = await processResults(context).then(
      () => null,
      (reason: Error) => reason,
    );
    expect(error?.name).toBe("InvalidResultsJob");
    expect(await onResultsError({ context, error: error! })).toEqual({ action: "dead_letter", reason: "invalid input" });
    expect(recorded).not.toHaveBeenCalled();
  });

  test("earlier attempts retry with the configured back-off", async () => {
    const recorded = stub(resultRepository, "recordFailure", async () => undefined);
    const decision = await onResultsError({ context: contextFor({ formId: FORM_ID }, RESULTS_DELIVERY.maxAttempts - 1), error: new Error("down") });
    expect(decision).toEqual({ action: "retry" });
    expect(recorded).not.toHaveBeenCalled();
  });

  test("the last attempt marks the form as failed before its dead letter", async () => {
    const recorded = stub(resultRepository, "recordFailure", async () => undefined);
    const decision = await onResultsError({ context: contextFor({ formId: FORM_ID }, RESULTS_DELIVERY.maxAttempts), error: new Error("down") });
    expect(decision.action).toBe("dead_letter");
    expect(recorded).toHaveBeenCalledWith(FORM_ID);
  });

  test("a marker that cannot be written still ends in the dead letters", async () => {
    stub(resultRepository, "recordFailure", async () => {
      throw new Error("database unavailable");
    });
    const decision = await onResultsError({ context: contextFor({ formId: FORM_ID }, RESULTS_DELIVERY.maxAttempts), error: new Error("down") });
    expect(decision.action).toBe("dead_letter");
  });
});

describe("lifecycle scan", () => {
  test("hands every pending form to the job, page by page, with coalesced keys", async () => {
    const first = Array.from({ length: SUBMIT_BATCH }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
    const pages = [first, [FORM_ID]];
    const pendingWork = stub(resultRepository, "pendingWork", async () => pages.shift() ?? []);
    const result = await submitPending(new AbortController().signal);
    expect(result).toEqual({ accepted: SUBMIT_BATCH + 1, duplicates: 0 });
    expect(pendingWork).toHaveBeenCalledTimes(2);
    expect((pendingWork.mock.calls[1] as unknown as [{ after: string | null }])[0].after).toBe(first.at(-1)!);
    const submitted = [...(job.submitMany.mock.calls[1] as unknown as [Iterable<unknown>])[0]];
    expect(submitted).toEqual([{ key: `form:${FORM_ID}`, input: { formId: FORM_ID }, coalesce: true }]);
  });

  test("a failing close does not stop the hand-over", async () => {
    stub(formRepository, "lockExpired", async () => {
      throw new Error("database unavailable");
    });
    stub(resultRepository, "pendingWork", async () => [FORM_ID]);
    await runLifecycle(new AbortController().signal);
    expect(job.submitMany).toHaveBeenCalledTimes(1);
  });

  test("starts the worker before the scan and drains it after the scan stopped", async () => {
    const running = await startLifecycle();
    const [options, handler] = job.process.mock.calls[0] as unknown as [{ concurrency: number; onError: unknown }, unknown];
    expect(options.onError).toBe(onResultsError);
    expect(handler).toBe(processResults);
    await running.stop();
    expect(order).toEqual(["process", "interval", "interval.stop", "worker.stop", "worker.drain"]);
  });
});
