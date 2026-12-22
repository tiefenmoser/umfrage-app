import { z } from "zod";
import { storableText } from "../text";
import { defineQuestionType, isUnanswered, mean, median } from "./types";

export const ScaleSummarySchema = z
  .object({
    kind: z.literal("scale"),
    answered: z.number().int().nonnegative(),
    min: z.number().int(),
    max: z.number().int(),
    /** `counts[i]` answers chose `min + i`. */
    counts: z.array(z.number().int().nonnegative()),
    mean: z.number().nullable(),
    median: z.number().nullable(),
  })
  .strict();
export type ScaleSummary = z.infer<typeof ScaleSummarySchema>;

const parseStep = (min: number, max: number, value: unknown) => {
  if (isUnanswered(value)) return { ok: true as const, value: null };
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isInteger(number)) return { ok: false as const, issue: "invalid" as const };
  if (number < min || number > max) return { ok: false as const, issue: "out_of_range" as const };
  return { ok: true as const, value: number };
};

const accumulateSteps = (min: number, max: number) => {
  const counts = Array.from({ length: max - min + 1 }, () => 0);
  const values: number[] = [];
  return {
    add: (answer: unknown) => {
      if (typeof answer !== "number" || !Number.isInteger(answer) || answer < min || answer > max) return;
      counts[answer - min] = (counts[answer - min] ?? 0) + 1;
      values.push(answer);
    },
    finish: (): ScaleSummary => ({ kind: "scale", answered: values.length, min, max, counts, mean: mean(values), median: median(values) }),
  };
};

const LinearScaleConfigSchema = z
  .object({
    min: z.union([z.literal(0), z.literal(1)]),
    max: z.number().int().min(2).max(10),
    minLabel: z.string().overwrite(storableText).trim().max(60).optional(),
    maxLabel: z.string().overwrite(storableText).trim().max(60).optional(),
  })
  .strict();
type LinearScaleConfig = z.infer<typeof LinearScaleConfigSchema>;

export const linearScale = defineQuestionType<LinearScaleConfig, number, ScaleSummary>({
  id: "linear_scale",
  config: LinearScaleConfigSchema,
  defaultConfig: () => ({ min: 1, max: 5 }),
  parseAnswer: (config, value) => parseStep(config.min, config.max, value),
  accumulate: (config) => accumulateSteps(config.min, config.max),
  summary: ScaleSummarySchema,
});

/** Stars from 1 to 5, as the platform's rating control draws them; `max` keeps room for other scales later. */
const RatingConfigSchema = z.object({ max: z.literal(5).default(5) }).strict();
type RatingConfig = z.infer<typeof RatingConfigSchema>;

export const rating = defineQuestionType<RatingConfig, number, ScaleSummary>({
  id: "rating",
  config: RatingConfigSchema,
  defaultConfig: () => ({ max: 5 }),
  parseAnswer: (config, value) => parseStep(1, config.max, value),
  accumulate: (config) => accumulateSteps(1, config.max),
  summary: ScaleSummarySchema,
});
