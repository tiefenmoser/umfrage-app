import { afterEach, describe, expect, mock, test } from "bun:test";
import { TOKEN } from "./fixtures";

// Rate limits need Cloud's Redis, bound at app.start(); these tests check routing and envelopes.
const limits: unknown[] = [];
let signedInUser: { id: string } | null = null;
const realServer = await import("@k2b/cloud/server");
mock.module("@k2b/cloud/server", () => ({
  ...realServer,
  rateLimit: (config: unknown) => async (_c: unknown, next: () => Promise<void>) => {
    limits.push(config);
    return next();
  },
  getUserBackedActor: () => signedInUser,
}));

const { default: api } = await import("../src/api");
const { downloadBody } = await import("../src/api/shared");
const { respondingService } = await import("../src/service");

const restore: (() => void)[] = [];
const stub = <K extends keyof typeof respondingService>(key: K, implementation: (...args: never[]) => unknown) => {
  const original = respondingService[key];
  const fn = mock(implementation);
  (respondingService as Record<K, unknown>)[key] = fn;
  restore.push(() => {
    (respondingService as Record<K, unknown>)[key] = original;
  });
  return fn;
};
afterEach(() => {
  for (const reset of restore.splice(0).reverse()) reset();
  limits.length = 0;
  signedInUser = null;
});

const publicForm = {
  title: "Team survey",
  description: "",
  responseMode: "anonymous",
  dueAt: "2027-01-01T00:00:00.000Z",
  accepting: true,
  definition: { schemaVersion: 1, kind: "survey", questions: [] },
  signedIn: false,
  own: null,
};

describe("downloads", () => {
  test("a complete download holds every chunk", async () => {
    async function* chunks() {
      yield '{"a":[';
      yield "]}";
    }
    expect(await new Response(downloadBody(chunks())).json()).toEqual({ a: [] });
  });

  test("a failure after the first byte breaks the download instead of ending it", async () => {
    async function* chunks() {
      yield '{"a":[';
      throw new Error("database gone");
    }
    const reader = downloadBody(chunks()).getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('{"a":[');
    await expect(reader.read()).rejects.toThrow("database gone");
  });

  test("a cancelled download stops producing", async () => {
    let stopped = false;
    async function* chunks() {
      try {
        while (true) yield "x";
      } finally {
        stopped = true;
      }
    }
    const reader = downloadBody(chunks()).getReader();
    await reader.read();
    await reader.cancel();
    expect(stopped).toBe(true);
  });
});

describe("routes", () => {
  test("collaborator routes need a session", async () => {
    const response = await api.request("/");
    expect(response.status).toBe(401);
  });

  test("a share link opens without a session, as a visitor without identity", async () => {
    const readPublic = stub("readPublic", async () => ({ ok: true, data: publicForm }));
    const response = await api.request(`/public/${TOKEN}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(publicForm);
    expect(readPublic).toHaveBeenCalledWith({ token: TOKEN, respondent: null });
  });

  test("a malformed token reaches the service, which answers as for an unknown link", async () => {
    const readPublic = stub("readPublic", async () => ({ ok: false, error: { code: "NOT_FOUND", message: "Form not found", status: 404 } }));
    const response = await api.request("/public/not-a-token");
    expect(response.status).toBe(404);
    expect(readPublic).toHaveBeenCalledWith({ token: "not-a-token", respondent: null });
  });

  test("refused answers come back with the issue of each question", async () => {
    stub("submit", async () => ({
      ok: false,
      error: { code: "INVALID_ANSWERS", message: "Some answers need attention", status: 400, params: { fields: { name: "required" } } },
    }));
    const response = await api.request(`/public/${TOKEN}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answers: {} }),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; message: string; fields: Record<string, string> };
    expect(body.code).toBe("INVALID_ANSWERS");
    expect(body.fields).toEqual({ name: "required" });
    // The message is the person's language, not the service's words.
    expect(body.message).toBe("Some answers need your attention.");
  });

  test("people behind one address have room; a signed-in person has a limit of their own", async () => {
    stub("submit", async () => ({ ok: true, data: { submittedAt: "2026-12-21T10:00:00.000Z", editable: false } }));
    stub("updateOwn", async () => ({ ok: true, data: { submittedAt: "2026-12-21T10:00:00.000Z", editable: true } }));
    const send = (path: string, method: string) =>
      api.request(`/public/${TOKEN}${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: {} }) });
    await send("/responses", "POST");
    signedInUser = { id: "11111111-1111-4111-8111-111111111111" };
    await send("/responses", "POST");
    await send("/responses/mine", "PUT");
    expect(limits).toEqual([
      { keyBy: "ip", limitPerSecond: 300, windowSecs: 600 },
      { keyBy: "user", limitPerSecond: 20, windowSecs: 600 },
      { keyBy: "user", limitPerSecond: 20, windowSecs: 600 },
    ]);
  });

  test("a stored response answers 201", async () => {
    const submit = stub("submit", async () => ({ ok: true, data: { submittedAt: "2026-12-21T10:00:00.000Z", editable: false } }));
    const response = await api.request(`/public/${TOKEN}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answers: { name: "Ada" } }),
    });
    expect(response.status).toBe(201);
    expect(submit).toHaveBeenCalledWith({ token: TOKEN, answers: { name: "Ada" }, respondent: null });
  });
});
