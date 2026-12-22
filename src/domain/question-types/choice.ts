import { z } from "zod";
import { storableText } from "../text";
import { defineQuestionType, isUnanswered } from "./types";

export const MAX_OPTIONS = 100;
export const OptionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);

const OptionSchema = z
  .object({
    id: OptionIdSchema,
    label: z.string().overwrite(storableText).trim().min(1).max(200),
  })
  .strict();
export type ChoiceOption = z.infer<typeof OptionSchema>;

const options = z
  .array(OptionSchema)
  .min(1)
  .max(MAX_OPTIONS)
  .refine((list) => new Set(list.map((option) => option.id)).size === list.length, "Option IDs must be unique");

export const ChoiceSummarySchema = z
  .object({
    kind: z.literal("choice"),
    multiple: z.boolean(),
    answered: z.number().int().nonnegative(),
    counts: z.array(z.object({ optionId: z.string(), label: z.string(), count: z.number().int().nonnegative() }).strict()),
  })
  .strict();
export type ChoiceSummary = z.infer<typeof ChoiceSummarySchema>;

const SingleConfigSchema = z.object({ options }).strict();
type SingleConfig = z.infer<typeof SingleConfigSchema>;

const defaultOptions = (): ChoiceOption[] => [
  { id: "o1", label: "Option 1" },
  { id: "o2", label: "Option 2" },
];

/** Counts per option in the configured order; answers naming a removed option are skipped. */
const countOptions = (list: readonly ChoiceOption[], multiple: boolean) => {
  const counts = new Map(list.map((option) => [option.id, 0]));
  let answered = 0;
  return {
    add: (chosen: readonly string[]) => {
      const known = chosen.filter((id) => counts.has(id));
      if (known.length === 0) return;
      answered += 1;
      for (const id of new Set(known)) counts.set(id, (counts.get(id) ?? 0) + 1);
    },
    finish: (): ChoiceSummary => ({
      kind: "choice",
      multiple,
      answered,
      counts: list.map((option) => ({ optionId: option.id, label: option.label, count: counts.get(option.id) ?? 0 })),
    }),
  };
};

const singleChoiceType = (id: "single_choice" | "dropdown") =>
  defineQuestionType<SingleConfig, string, ChoiceSummary>({
    id,
    config: SingleConfigSchema,
    defaultConfig: () => ({ options: defaultOptions() }),
    parseAnswer: (config, value) => {
      if (isUnanswered(value)) return { ok: true, value: null };
      if (typeof value !== "string" || !config.options.some((option) => option.id === value)) return { ok: false, issue: "invalid" };
      return { ok: true, value };
    },
    accumulate: (config) => {
      const counter = countOptions(config.options, false);
      return { add: (answer) => typeof answer === "string" && counter.add([answer]), finish: counter.finish };
    },
    summary: ChoiceSummarySchema,
  });

export const singleChoice = singleChoiceType("single_choice");
export const dropdown = singleChoiceType("dropdown");

const MultipleConfigSchema = z
  .object({
    options,
    minSelected: z.number().int().min(0).max(MAX_OPTIONS).optional(),
    maxSelected: z.number().int().min(1).max(MAX_OPTIONS).optional(),
  })
  .strict()
  .refine((config) => config.minSelected === undefined || config.maxSelected === undefined || config.minSelected <= config.maxSelected, {
    message: "minSelected must not exceed maxSelected",
  });
type MultipleConfig = z.infer<typeof MultipleConfigSchema>;

/** More options must be chosen than the question has, so nobody can answer it. */
export const hasUnreachableMinimum = (config: unknown): boolean => {
  const { minSelected, options } = config as MultipleConfig;
  return minSelected !== undefined && minSelected > options.length;
};

export const multipleChoice = defineQuestionType<MultipleConfig, string[], ChoiceSummary>({
  id: "multiple_choice",
  config: MultipleConfigSchema,
  defaultConfig: () => ({ options: defaultOptions() }),
  parseAnswer: (config, value) => {
    if (isUnanswered(value)) return { ok: true, value: null };
    if (!Array.isArray(value) || value.length > config.options.length) return { ok: false, issue: "invalid" };
    const known = new Set(config.options.map((option) => option.id));
    if (!value.every((entry): entry is string => typeof entry === "string" && known.has(entry))) return { ok: false, issue: "invalid" };
    const chosen = [...new Set(value)];
    if (config.minSelected !== undefined && chosen.length < config.minSelected) return { ok: false, issue: "too_few" };
    if (config.maxSelected !== undefined && chosen.length > config.maxSelected) return { ok: false, issue: "too_many" };
    // Stored in the configured order, so equal choices compare equal.
    return { ok: true, value: config.options.map((option) => option.id).filter((id) => chosen.includes(id)) };
  },
  accumulate: (config) => {
    const counter = countOptions(config.options, true);
    return {
      add: (answer) => Array.isArray(answer) && counter.add(answer.filter((entry): entry is string => typeof entry === "string")),
      finish: counter.finish,
    };
  },
  summary: ChoiceSummarySchema,
});
