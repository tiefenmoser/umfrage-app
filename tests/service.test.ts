import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { PermissionContext } from "@k2b/cloud/server";
import { type Decision, FORM_ID, fakePermissions, formContext, publishedDefinition, storedForm, TOKEN, USER_ID } from "./fixtures";

// The platform binds `sql` at app.start(); before that every access throws. A stub runs
// transactions on itself; the repositories below are replaced per test.
const sql: unknown = Object.assign((_strings: TemplateStringsArray) => Promise.resolve([]), {
  begin: async (run: (tx: unknown) => Promise<unknown>) => run(sql),
});
let current: PermissionContext = fakePermissions("none").permissions;
const realCloud = await import("@k2b/cloud");
const realServer = await import("@k2b/cloud/server");
const createAccess = mock(async () => ({ ok: true as const, data: { id: "33333333-3333-4333-8333-333333333333" } }));
const deleteAccess = mock(async () => ({ ok: true as const, data: undefined }));
mock.module("@k2b/cloud", () => ({ ...realCloud, sql }));
mock.module("@k2b/cloud/server", () => ({
  ...realServer,
  // Only Cloud's real contexts issue proofs; the fake ones hand out `{ id }`.
  authorizedId: (proof: { id: string }) => proof.id,
  // Transactions check with a context of their own: the same decision as the test's.
  createPermissionContext: () => current,
  createAccess,
  deleteAccess,
}));

const { formRepository, versionRepository } = await import("../src/data/forms");
const { linkRepository } = await import("../src/data/links");
const { responseRepository } = await import("../src/data/responses");
const { resultRepository } = await import("../src/data/results");
const { app } = await import("../src/config");
const { audit } = await import("@k2b/cloud/services");
const { formsService, linksService, resultsService, respondingService, formAccessService } = await import("../src/service");

const restore: (() => void)[] = [];
/** Replaces one method for the test and records each call. */
const stub = <T extends object, K extends keyof T>(target: T, key: K, implementation: (...args: never[]) => unknown) => {
  const original = target[key];
  const fn = mock(implementation);
  (target as Record<K, unknown>)[key] = fn;
  restore.push(() => {
    (target as Record<K, unknown>)[key] = original;
  });
  return fn;
};

const as = (decision: Decision) => {
  const fake = fakePermissions(decision);
  current = fake.permissions;
  return formContext(fake.permissions);
};

/** Every write a denied caller must never reach. */
let writes: ReturnType<typeof mock>[] = [];
let audited: ReturnType<typeof mock>;

beforeEach(() => {
  stub(formRepository, "lock", async () => true);
  stub(formRepository, "get", async () => storedForm());
  stub(versionRepository, "latest", async () => ({ version: 1, definition: publishedDefinition }));
  stub(versionRepository, "all", async () => [{ version: 1, definition: publishedDefinition, publishedAt: "2026-12-01T08:00:00.000Z" }]);
  stub(linkRepository, "formIdForHash", async () => FORM_ID);
  stub(responseRepository, "count", async () => 0);
  stub(app.settings, "get", async () => 10_000);
  audited = stub(audit, "recordResult", async (params: { result: unknown }) => params.result);
  writes = [
    stub(formRepository, "update", async () => undefined),
    stub(formRepository, "saveDraft", async () => undefined),
    stub(formRepository, "setStatus", async () => undefined),
    stub(formRepository, "remove", async () => true),
    stub(versionRepository, "insert", async () => 2),
    stub(linkRepository, "insert", async () => ({ id: "l", formId: FORM_ID, tokenEncrypted: "x", createdAt: "2026-12-01T08:00:00.000Z" })),
    stub(linkRepository, "revokeActive", async () => undefined),
    stub(resultRepository, "markStale", async () => undefined),
    stub(responseRepository, "insert", async () => ({ submittedAt: "2026-12-21T10:00:00.000Z" })),
    stub(responseRepository, "updateOwnTracked", async () => ({ submittedAt: "2026-12-21T10:00:00.000Z" })),
  ];
});

afterEach(() => {
  for (const reset of restore.splice(0).reverse()) reset();
  deleteAccess.mockClear();
});

const expectNoWrites = () => {
  for (const write of writes) expect(write).not.toHaveBeenCalled();
  expect(deleteAccess).not.toHaveBeenCalled();
};

const ONE_DAY = 86_400_000;
const future = () => new Date(Date.now() + ONE_DAY).toISOString();
const expected = storedForm().updatedAt;

describe("collaborator entries refuse a caller without the needed grant", () => {
  const entries: [string, Decision, (ctx: ReturnType<typeof as>) => Promise<{ ok: boolean; error?: { code: string } }>][] = [
    ["read a form", "none", (ctx) => formsService.read({ id: FORM_ID, ctx })],
    ["change settings", "read", (ctx) => formsService.update({ id: FORM_ID, title: "New", expectedUpdatedAt: expected, ctx })],
    [
      "save the draft",
      "read",
      (ctx) => formsService.saveDraft({ id: FORM_ID, definition: publishedDefinition as never, expectedUpdatedAt: expected, ctx }),
    ],
    ["publish", "read", (ctx) => formsService.publish({ id: FORM_ID, expectedUpdatedAt: expected, ctx, userId: USER_ID })],
    ["close", "read", (ctx) => formsService.close({ id: FORM_ID, expectedUpdatedAt: expected, ctx })],
    ["reopen", "read", (ctx) => formsService.reopen({ id: FORM_ID, dueAt: future(), expectedUpdatedAt: expected, ctx })],
    ["delete", "write", (ctx) => formsService.remove({ id: FORM_ID, ctx })],
    ["show the share link", "read", (ctx) => linksService.get({ id: FORM_ID, ctx })],
    ["renew the share link", "write", (ctx) => linksService.rotate({ id: FORM_ID, ctx })],
    ["read results", "none", (ctx) => resultsService.results({ id: FORM_ID, ctx })],
    ["list responses", "read", (ctx) => resultsService.responses({ id: FORM_ID, limit: 50, respondents: false, ctx })],
    ["list responses with names", "write", (ctx) => resultsService.responses({ id: FORM_ID, limit: 50, respondents: true, ctx })],
    ["export", "read", (ctx) => resultsService.exportForm({ id: FORM_ID, responses: true, respondents: false, ctx })],
    ["export with names", "write", (ctx) => resultsService.exportForm({ id: FORM_ID, responses: true, respondents: true, ctx })],
    ["list collaborators", "none", (ctx) => formAccessService.list({ formId: FORM_ID, ctx })],
  ];
  for (const [name, decision, run] of entries) {
    test(`${name} as ${decision}`, async () => {
      const result = await run(as(decision));
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe("FORBIDDEN");
      expectNoWrites();
    });
  }
});

describe("form lifecycle rules", () => {
  test("publishing needs a due date in the future", async () => {
    stub(formRepository, "get", async () => storedForm({ status: "draft", publishedVersion: null, dueAt: null, draft: publishedDefinition }));
    const missing = await formsService.publish({ id: FORM_ID, expectedUpdatedAt: expected, ctx: as("write"), userId: USER_ID });
    expect(!missing.ok && missing.error.code).toBe("DUE_DATE_REQUIRED");

    stub(formRepository, "get", async () =>
      storedForm({ status: "draft", publishedVersion: null, dueAt: new Date(Date.now() - ONE_DAY).toISOString(), draft: publishedDefinition }),
    );
    const past = await formsService.publish({ id: FORM_ID, expectedUpdatedAt: expected, ctx: as("write"), userId: USER_ID });
    expect(!past.ok && past.error.code).toBe("DUE_DATE_PAST");
    expectNoWrites();
  });

  test("a stale edit is refused", async () => {
    const result = await formsService.update({ id: FORM_ID, title: "New", expectedUpdatedAt: "2020-01-01T00:00:00.000Z", ctx: as("write") });
    expect(!result.ok && result.error.code).toBe("CONFLICT");
    expectNoWrites();
  });

  test("who answers is fixed once the form is published, even without responses", async () => {
    stub(formRepository, "get", async () => storedForm({ publishedVersion: 1, responseCount: 0 }));
    const result = await formsService.update({ id: FORM_ID, responseMode: "tracked", expectedUpdatedAt: expected, ctx: as("write") });
    expect(!result.ok && result.error.code).toBe("MODE_LOCKED");
    expectNoWrites();
  });

  test("who answers can change while the form is a draft", async () => {
    stub(formRepository, "get", async () => storedForm({ status: "draft", publishedVersion: null }));
    await formsService.update({ id: FORM_ID, responseMode: "tracked", expectedUpdatedAt: expected, ctx: as("write") });
    expect(writes[0]).toHaveBeenCalledTimes(1);
  });

  test("a form is created only with a credential that may write, and a user to manage it", async () => {
    const created = stub(formRepository, "create", async () => storedForm({ status: "draft", publishedVersion: null }));
    const data = { title: "New", description: "", responseMode: "anonymous", kind: "survey" } as const;
    const key = (scopes: string[], delegatedUser: unknown = { id: USER_ID }) =>
      formContext(fakePermissions("admin").permissions, {
        kind: "service_account",
        serviceAccount: { id: "22222222-2222-4222-8222-222222222222", kind: delegatedUser ? "user_delegated" : "standalone" },
        delegatedUser,
        credentialId: "c",
        scopes,
      } as never);
    for (const ctx of [key(["forms:read"]), key(["read"]), key(["other:admin"]), key(["forms:admin"], null)]) {
      const refused = await formsService.create({ data, ctx, locale: "en" });
      expect(!refused.ok && refused.error.code).toBe("FORBIDDEN");
    }
    expect(created).not.toHaveBeenCalled();

    // The key manages the form for its user, but itself never beyond its scope.
    const written = await formsService.create({ data, ctx: key(["forms:write"]), locale: "en" });
    expect(written.ok && written.data.permission).toBe("write");
    const session = await formsService.create({ data, ctx: as("none"), locale: "en" });
    expect(session.ok && session.data.permission).toBe("admin");
    expect((created.mock.calls[0] as unknown as [{ createdBy: string }])[0].createdBy).toBe(USER_ID);
  });

  test("results wait for the form to close", async () => {
    const result = await resultsService.results({ id: FORM_ID, ctx: as("admin") });
    expect(!result.ok && result.error.code).toBe("RESULTS_NOT_READY");
  });
});

describe("responding through a share link", () => {
  const answers = { name: "Ada", pick: "a" };

  test("an anonymous form stores no identity, even from a signed-in person", async () => {
    const insert = writes[8]!;
    const result = await respondingService.submit({ token: TOKEN, answers, respondent: { userId: USER_ID } });
    expect(result.ok).toBe(true);
    expect(insert).toHaveBeenCalledTimes(1);
    const [stored] = insert.mock.calls[0] as unknown as [{ userId: string | null; mode: string }];
    expect(stored.userId).toBeNull();
    expect(stored.mode).toBe("anonymous");
    if (result.ok) expect(result.data.editable).toBe(false);

    const read = await respondingService.readPublic({ token: TOKEN, respondent: { userId: USER_ID } });
    expect(read.ok && read.data.own).toBeNull();
    expect(read.ok && read.data.signedIn).toBe(false);
  });

  test("a tracked form needs a signed-in account and records it", async () => {
    stub(formRepository, "get", async () => storedForm({ responseMode: "tracked" }));
    const insert = writes[8]!;
    const anonymous = await respondingService.submit({ token: TOKEN, answers, respondent: null });
    expect(!anonymous.ok && anonymous.error.code).toBe("UNAUTHENTICATED");
    expect(insert).not.toHaveBeenCalled();

    const signedIn = await respondingService.submit({ token: TOKEN, answers, respondent: { userId: USER_ID } });
    expect(signedIn.ok).toBe(true);
    const [stored] = insert.mock.calls[0] as unknown as [{ userId: string | null }];
    expect(stored.userId).toBe(USER_ID);
    if (signedIn.ok) expect(signedIn.data.editable).toBe(true);
  });

  test("answers after the due date are refused, before the sweep closes the form", async () => {
    stub(formRepository, "get", async () => storedForm({ status: "open", dueAt: new Date(Date.now() - 1000).toISOString() }));
    const result = await respondingService.submit({ token: TOKEN, answers, respondent: null });
    expect(!result.ok && result.error.code).toBe("NOT_ACCEPTING");
    const read = await respondingService.readPublic({ token: TOKEN, respondent: null });
    expect(read.ok && read.data.accepting).toBe(false);
    expectNoWrites();
  });

  test("refused answers name their questions", async () => {
    const result = await respondingService.submit({ token: TOKEN, answers: { pick: "zzz" }, respondent: null });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("INVALID_ANSWERS");
    expect(result.error.params?.fields).toEqual({ name: "required", pick: "invalid" });
    expectNoWrites();
  });

  test("a tracked respondent can change a response that answers a removed question", async () => {
    stub(formRepository, "get", async () => storedForm({ responseMode: "tracked" }));
    const update = writes[9]!;
    const result = await respondingService.updateOwn({ token: TOKEN, answers: { ...answers, removed: "old" }, respondent: { userId: USER_ID } });
    expect(result.ok).toBe(true);
    expect((update.mock.calls[0] as unknown as [{ answers: unknown }])[0].answers).toEqual(answers);
  });

  test("a full form takes no further response", async () => {
    stub(app.settings, "get", async () => 2);
    stub(responseRepository, "count", async () => 2);
    const result = await respondingService.submit({ token: TOKEN, answers, respondent: null });
    expect(!result.ok && result.error.code).toBe("RESPONSE_LIMIT");
  });

  test("a revoked or unknown link opens nothing", async () => {
    stub(linkRepository, "formIdForHash", async () => null);
    const read = await respondingService.readPublic({ token: TOKEN, respondent: null });
    expect(!read.ok && read.error.code).toBe("NOT_FOUND");
    const submit = await respondingService.submit({ token: TOKEN, answers, respondent: null });
    expect(!submit.ok && submit.error.code).toBe("NOT_FOUND");
  });

  test("a malformed token opens nothing and is never looked up", async () => {
    const lookup = stub(linkRepository, "formIdForHash", async () => FORM_ID);
    const read = await respondingService.readPublic({ token: "not-a-token", respondent: null });
    expect(!read.ok && read.error.code).toBe("NOT_FOUND");
    expect(lookup).not.toHaveBeenCalled();
  });

  test("a draft opens nothing", async () => {
    stub(formRepository, "get", async () => storedForm({ status: "draft", publishedVersion: null }));
    const read = await respondingService.readPublic({ token: TOKEN, respondent: null });
    expect(!read.ok && read.error.code).toBe("NOT_FOUND");
  });

  test("only tracked responses can be changed", async () => {
    const result = await respondingService.updateOwn({ token: TOKEN, answers, respondent: { userId: USER_ID } });
    expect(!result.ok && result.error.code).toBe("NOT_TRACKED");
    expect(writes[9]).not.toHaveBeenCalled();
  });
});

describe("export and responses", () => {
  const exported = async (decision: Decision, choice: { responses: boolean; respondents: boolean }) => {
    const result = await resultsService.exportForm({ id: FORM_ID, ...choice, ctx: as(decision) });
    if (!result.ok) throw new Error(result.error.code);
    let text = "";
    for await (const chunk of result.data.chunks) text += chunk;
    return JSON.parse(text) as { includes: unknown; summary: { responses: number }; responses?: { respondent: unknown; answers: unknown }[] };
  };
  const row = { id: "r1", version: 1, submittedAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z", userId: USER_ID, answers: { name: "Ada" }, cursor: { submittedAt: "2026-12-20T10:00:00.000123Z", id: "44444444-4444-4444-8444-444444444444" } };
  let names: ReturnType<typeof stub>;
  let page: ReturnType<typeof stub>;
  beforeEach(() => {
    stub(formRepository, "get", async () => storedForm({ status: "closed", responseMode: "tracked", closedAt: "2026-12-21T10:00:00.000Z" }));
    stub(resultRepository, "get", async () => ({
      formId: FORM_ID,
      version: 1,
      summary: { responses: 1, timeline: [], questions: {} },
      responseCount: 1,
      computedAt: "2026-12-21T10:00:00.000Z",
      stale: false,
    }));
    page = stub(responseRepository, "page", async () => [row]);
    names = stub(responseRepository, "displayNames", async () => new Map([[USER_ID, "Ada Lovelace"]]));
  });

  test("identifies nobody unless names were asked for, even for an admin", async () => {
    const document = await exported("admin", { responses: true, respondents: false });
    expect(document.includes).toEqual({ responses: true, respondents: false });
    expect(document.responses).toHaveLength(1);
    expect(document.responses![0]).toMatchObject({ respondent: null, answers: { name: "Ada" } });
    expect(JSON.stringify(document.responses)).not.toContain(USER_ID);
    expect(names).not.toHaveBeenCalled();
  });

  test("holds the names an admin asked for", async () => {
    const document = await exported("admin", { responses: true, respondents: true });
    expect(document.includes).toEqual({ responses: true, respondents: true });
    expect(document.responses![0]!.respondent).toEqual({ userId: USER_ID, displayName: "Ada Lovelace" });
  });

  const attempt = (decision: Decision, respondents: boolean) =>
    resultsService.exportForm({ id: FORM_ID, responses: true, respondents, ctx: as(decision), requestId: "req-1" });

  test("an export with names is audited before anything is handed out", async () => {
    const result = await attempt("admin", true);
    expect(result.ok).toBe(true);
    expect(page).not.toHaveBeenCalled();
    expect(audited).toHaveBeenCalledTimes(1);
    expect(audited.mock.calls[0]![0]).toMatchObject({
      action: "forms.form.respondents.export",
      actor: { userId: USER_ID, uid: "test" },
      target: { type: "form", id: FORM_ID },
      metadata: { actorKind: "user", responses: true },
      requestId: "req-1",
      result: { ok: true },
    });
  });

  test("refused attempts to export names are audited", async () => {
    for (const decision of ["none", "read", "write"] as const) {
      audited.mockClear();
      const result = await attempt(decision, true);
      expect(!result.ok && result.error.code).toBe("FORBIDDEN");
      expect(audited).toHaveBeenCalledTimes(1);
      expect(audited.mock.calls[0]![0]).toMatchObject({ result: { ok: false, error: { status: 403 } } });
    }
  });

  test("without an audit record there is no export with names", async () => {
    stub(audit, "recordResult", async () => {
      throw new Error("audit storage unavailable");
    });
    const result = await attempt("admin", true);
    expect(!result.ok && result.error.status).toBe(500);
    expect(page).not.toHaveBeenCalled();
    expect(names).not.toHaveBeenCalled();
    // An export without names does not depend on the audit log.
    expect((await attempt("admin", false)).ok).toBe(true);
  });

  const listed = (decision: Decision, respondents: boolean) =>
    resultsService.responses({ id: FORM_ID, limit: 50, respondents, ctx: as(decision), requestId: "req-2" });

  test("a page of responses identifies nobody unless names were asked for, even for an admin", async () => {
    const result = await listed("admin", false);
    expect(result.ok && result.data.items).toMatchObject([{ respondent: null, answers: { name: "Ada" } }]);
    expect(names).not.toHaveBeenCalled();
    expect(audited).not.toHaveBeenCalled();
  });

  test("the next page continues at the exact position of the last row", async () => {
    const list = (cursor?: string) => resultsService.responses({ id: FORM_ID, limit: 1, respondents: false, cursor, ctx: as("write") });
    const first = await list();
    if (!first.ok) throw new Error(first.error.code);
    expect(first.data.items[0]).not.toHaveProperty("cursor");
    await list(first.data.nextCursor!);
    expect((page.mock.calls[1] as unknown as [{ after: unknown }])[0].after).toEqual(row.cursor);
  });

  test("a cursor with a cut-off or impossible time is refused before the database", async () => {
    for (const submittedAt of ["2026-12-20T10:00:00.000Z", "2026-02-30T10:00:00.000000Z", "now"]) {
      const cursor = Buffer.from(JSON.stringify({ submittedAt, id: row.cursor.id })).toString("base64url");
      const result = await resultsService.responses({ id: FORM_ID, limit: 1, respondents: false, cursor, ctx: as("write") });
      expect(!result.ok && result.error.code).toBe("BAD_INPUT");
    }
    expect(page).not.toHaveBeenCalled();
  });

  test("a page with names is audited, allowed or refused", async () => {
    const result = await listed("admin", true);
    expect(result.ok && result.data.items[0]!.respondent).toEqual({ userId: USER_ID, displayName: "Ada Lovelace" });
    const refused = await listed("write", true);
    expect(!refused.ok && refused.error.code).toBe("FORBIDDEN");
    expect(audited).toHaveBeenCalledTimes(2);
    expect(audited.mock.calls[0]![0]).toMatchObject({
      action: "forms.form.respondents.view",
      actor: { userId: USER_ID },
      target: { type: "form", id: FORM_ID },
      metadata: { limit: 50, continued: false },
      requestId: "req-2",
      result: { ok: true },
    });
    expect(audited.mock.calls[1]![0]).toMatchObject({ result: { ok: false, error: { status: 403 } } });
  });

  test("without an audit record there is no page with names", async () => {
    stub(audit, "recordResult", async () => {
      throw new Error("audit storage unavailable");
    });
    const result = await listed("admin", true);
    expect(!result.ok && result.error.status).toBe(500);
    expect((await listed("admin", false)).ok).toBe(true);
  });

  test("an export without names is not audited", async () => {
    await attempt("admin", false);
    await attempt("read", false);
    expect(audited).not.toHaveBeenCalled();
  });

  test("without responses it is the form and its evaluation only", async () => {
    const document = await exported("write", { responses: false, respondents: false });
    expect(document.includes).toEqual({ responses: false, respondents: false });
    expect(document).not.toHaveProperty("responses");
    expect(document.summary.responses).toBe(1);
    expect(page).not.toHaveBeenCalled();
  });
});
