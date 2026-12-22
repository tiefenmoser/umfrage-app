import { z } from "zod";
import { defineQuestionType, isUnanswered, mean, median } from "./types";

/** Bins of the distribution a number summary draws. */
export const NUMBER_BINS = 10;
const LIMIT = 1e12;

export const NumberSummarySchema = z
  .object({
    kind: z.literal("number"),
    answered: z.number().int().nonnegative(),
    min: z.number().nullable(),
    max: z.number().nullable(),
    mean: z.number().nullable(),
    median: z.number().nullable(),
    bins: z.array(z.object({ from: z.number(), to: z.number(), count: z.number().int().nonnegative() }).strict()).max(NUMBER_BINS),
  })
  .strict();
export type NumberSummary = z.infer<typeof NumberSummarySchema>;

const NumberConfigSchema = z
  .object({
    min: z.number().min(-LIMIT).max(LIMIT).optional(),
    max: z.number().min(-LIMIT).max(LIMIT).optional(),
    integer: z.boolean().default(false),
  })
  .strict()
  .refine((config) => config.min === undefined || config.max === undefined || config.min <= config.max, {
    message: "min must not exceed max",
  });
type NumberConfig = z.infer<typeof NumberConfigSchema>;

/** Equal-width bins over the answered range; one bin when every answer is the same. */
export const binNumbers = (values: readonly number[]): NumberSummary["bins"] => {
  if (values.length === 0) return [];
  const low = Math.min(...values);
  const high = Math.max(...values);
  if (low === high) return [{ from: low, to: high, count: values.length }];
  const width = (high - low) / NUMBER_BINS;
  const bins = Array.from({ length: NUMBER_BINS }, (_, index) => ({ from: low + index * width, to: low + (index + 1) * width, count: 0 }));
  for (const value of values) {
    const index = Math.min(NUMBER_BINS - 1, Math.floor((value - low) / width));
    bins[index]!.count += 1;
  }
  return bins;
};

export const numberType = defineQuestionType<NumberConfig, number, NumberSummary>({
  id: "number",
  config: NumberConfigSchema,
  defaultConfig: () => ({ integer: false }),
  parseAnswer: (config, value) => {
    if (isUnanswered(value)) return { ok: true, value: null };
    const number = typeof value === "string" && value.trim() !== "" ? Number(value.trim().replace(",", ".")) : value;
    if (typeof number !== "number" || !Number.isFinite(number) || Math.abs(number) > LIMIT) return { ok: false, issue: "invalid" };
    if (config.integer && !Number.isInteger(number)) return { ok: false, issue: "invalid" };
    if ((config.min !== undefined && number < config.min) || (config.max !== undefined && number > config.max)) {
      return { ok: false, issue: "out_of_range" };
    }
    return { ok: true, value: number };
  },
  accumulate: () => {
    // Bounded by the response limit of a form.
    const values: number[] = [];
    return {
      add: (answer) => {
        if (typeof answer === "number" && Number.isFinite(answer)) values.push(answer);
      },
      finish: () => ({
        kind: "number",
        answered: values.length,
        min: values.length ? Math.min(...values) : null,
        max: values.length ? Math.max(...values) : null,
        mean: mean(values),
        median: median(values),
        bins: binNumbers(values),
      }),
    };
  },
  summary: NumberSummarySchema,
});
