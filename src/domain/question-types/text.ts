import { z } from "zod";
import { storableText } from "../text";
import { defineQuestionType, isUnanswered } from "./types";

/** Newest answers a summary keeps per text question; the export holds all of them. */
export const TEXT_SUMMARY_SAMPLES = 50;

export const TextSummarySchema = z
  .object({
    kind: z.literal("text"),
    answered: z.number().int().nonnegative(),
    latest: z.array(z.string()).max(TEXT_SUMMARY_SAMPLES),
  })
  .strict();
export type TextSummary = z.infer<typeof TextSummarySchema>;

const textType = (id: "short_text" | "long_text", limit: number) => {
  const config = z.object({ maxLength: z.number().int().min(1).max(limit).default(limit) }).strict();
  return defineQuestionType<z.infer<typeof config>, string, TextSummary>({
    id,
    config,
    defaultConfig: () => ({ maxLength: limit }),
    parseAnswer: (settings, value) => {
      if (isUnanswered(value)) return { ok: true, value: null };
      if (typeof value !== "string") return { ok: false, issue: "invalid" };
      const text = storableText(value).trim();
      if (!text) return { ok: true, value: null };
      if (text.length > settings.maxLength) return { ok: false, issue: "too_long" };
      // A short answer is one line; a long one keeps its line breaks.
      return { ok: true, value: id === "short_text" ? text.replace(/\s+/g, " ") : text };
    },
    accumulate: () => {
      let answered = 0;
      const latest: string[] = [];
      return {
        add: (answer) => {
          if (typeof answer !== "string" || !answer) return;
          answered += 1;
          latest.push(answer);
          if (latest.length > TEXT_SUMMARY_SAMPLES) latest.shift();
        },
        finish: () => ({ kind: "text", answered, latest: [...latest].reverse() }),
      };
    },
    summary: TextSummarySchema,
  });
};

export const shortText = textType("short_text", 500);
export const longText = textType("long_text", 10_000);
