import { describe, expect, test } from "bun:test";
import { localizeResult, messages } from "../src/i18n";
import { FORM_NOTIFICATIONS } from "../src/notifications";

describe("request-local presentation", () => {
  test("ships complete catalogs and regional fallback", () => {
    expect(messages.check()).toEqual([]);
    expect(messages.resolve(["de-CH"]).t.newForm).toBe("Neue Umfrage");
    expect(messages.resolve(["fr"]).t.newForm).toBe("New form");
    expect(messages.resolve(["de"]).t.responsesCount({ count: 1 })).toBe("1 Antwort");
    expect(messages.resolve(["de"]).t.responsesCount({ count: 2 })).toBe("2 Antworten");
  });

  test("keeps concurrent notification and email locales independent", async () => {
    const notification = FORM_NOTIFICATIONS.resultsReady;
    const data = { formId: "4f752f48-332f-4c72-89de-e843e0459afb", title: "Team survey", responses: 3 };
    const results = await Promise.all(
      ["en", "de-CH", "en"].map(async (locale) => ({
        notice: await notification.render(data, { locale }),
        email: await notification.email!(data, { locale }),
      })),
    );
    expect(results.map((result) => result.notice.title)).toEqual(["Results ready: Team survey", "Ergebnisse bereit: Team survey", "Results ready: Team survey"]);
    for (const result of results) expect(result.email.subject).toBe(result.notice.title);
    expect(results[0]?.notice.targetHref).toBe("/app/forms/4f752f48-332f-4c72-89de-e843e0459afb/results");
  });

  test("localizes errors without changing machine codes, status or params", () => {
    const error = {
      ok: false as const,
      error: { code: "INVALID_ANSWERS", status: 400 as const, message: "Internal diagnostic", params: { fields: { name: "required" } } },
    };
    const translated = localizeResult(error, "de");
    expect(translated.ok).toBeFalse();
    if (!translated.ok) {
      expect(translated.error.code).toBe("INVALID_ANSWERS");
      expect(translated.error.status).toBe(400);
      expect(translated.error.params).toEqual({ fields: { name: "required" } });
      expect(translated.error.message).toBe(messages.resolve(["de"]).t.invalidAnswers);
    }
    const success = { ok: true as const, data: { id: "unchanged" } };
    expect(localizeResult(success, "de")).toBe(success);
  });
});
