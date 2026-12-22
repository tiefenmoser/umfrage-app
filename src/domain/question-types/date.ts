import { z } from "zod";
import { defineQuestionType, isUnanswered } from "./types";

/** Months a date summary keeps; older ones are dropped from the distribution. */
export const DATE_SUMMARY_MONTHS = 120;

export const DateSummarySchema = z
  .object({
    kind: z.literal("date"),
    answered: z.number().int().nonnegative(),
    first: z.string().nullable(),
    last: z.string().nullable(),
    months: z.array(z.object({ month: z.string(), count: z.number().int().nonnegative() }).strict()).max(DATE_SUMMARY_MONTHS),
  })
  .strict();
export type DateSummary = z.infer<typeof DateSummarySchema>;

const DateConfigSchema = z.object({}).strict();
type DateConfig = z.infer<typeof DateConfigSchema>;

const isCalendarDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

export const dateType = defineQuestionType<DateConfig, string, DateSummary>({
  id: "date",
  config: DateConfigSchema,
  defaultConfig: () => ({}),
  parseAnswer: (_config, value) => {
    if (isUnanswered(value)) return { ok: true, value: null };
    if (typeof value !== "string" || !isCalendarDate(value)) return { ok: false, issue: "invalid" };
    return { ok: true, value };
  },
  accumulate: () => {
    let answered = 0;
    let first: string | null = null;
    let last: string | null = null;
    const months = new Map<string, number>();
    return {
      add: (answer) => {
        if (typeof answer !== "string" || !isCalendarDate(answer)) return;
        answered += 1;
        if (first === null || answer < first) first = answer;
        if (last === null || answer > last) last = answer;
        const month = answer.slice(0, 7);
        months.set(month, (months.get(month) ?? 0) + 1);
      },
      finish: () => ({
        kind: "date",
        answered,
        first,
        last,
        months: [...months.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(-DATE_SUMMARY_MONTHS)
          .map(([month, count]) => ({ month, count })),
      }),
    };
  },
  summary: DateSummarySchema,
});
