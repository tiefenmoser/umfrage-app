import { describe, expect, test } from "bun:test";
import { localizeResult, messages } from "../src/i18n";
import { TODO_NOTIFICATIONS } from "../src/notifications";

describe("request-local presentation", () => {
  test("ships complete catalogs and regional fallback", () => {
    expect(messages.check()).toEqual([]);
    expect(messages.resolve(["de-CH"]).t.newTodo).toBe("Neue Aufgabe");
    expect(messages.resolve(["fr"]).t.newTodo).toBe("New todo");
    expect(messages.resolve(["de"]).t.count({ count: 1 })).toBe("1 Aufgabe");
    expect(messages.resolve(["de"]).t.count({ count: 2 })).toBe("2 Aufgaben");
  });

  test("keeps concurrent notification and email locales independent", async () => {
    const notification = TODO_NOTIFICATIONS.todoCompleted;
    const data = { todoId: "4f752f48-332f-4c72-89de-e843e0459afb", title: "Release" };
    const results = await Promise.all(["en", "de-CH", "en"].map(async (locale) => ({
      notice: await notification.render(data, { locale }),
      email: await notification.email!(data, { locale }),
    })));
    expect(results.map((result) => result.notice.title)).toEqual(["Completed: Release", "Erledigt: Release", "Completed: Release"]);
    for (const result of results) expect(result.email.subject).toBe(result.notice.title);
  });

  test("localizes errors without changing machine codes, status or successful data", () => {
    const error = { ok: false as const, error: { code: "CONFLICT", status: 409 as const, message: "Internal diagnostic" } };
    const translated = localizeResult(error, "de");
    expect(translated.ok).toBeFalse();
    if (!translated.ok) {
      expect(translated.error.code).toBe("CONFLICT");
      expect(translated.error.status).toBe(409);
      expect(translated.error.message).toBe(messages.resolve(["de"]).t.conflict);
    }
    const success = { ok: true as const, data: { id: "unchanged" } };
    expect(localizeResult(success, "de")).toBe(success);
  });
});
