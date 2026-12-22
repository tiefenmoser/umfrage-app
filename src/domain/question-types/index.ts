import { z } from "zod";
import { ChoiceSummarySchema, dropdown, multipleChoice, singleChoice } from "./choice";
import { DateSummarySchema, dateType } from "./date";
import { NumberSummarySchema, numberType } from "./number";
import { linearScale, rating, ScaleSummarySchema } from "./scale";
import { longText, shortText, TextSummarySchema } from "./text";
import type { QuestionType } from "./types";

/**
 * Every question type, keyed by its stable ID. A new type is one module here plus
 * its browser part in `src/frontend/question-types`; stored definitions need no
 * migration because each question names its type.
 */
export const questionTypes = {
  short_text: shortText,
  long_text: longText,
  single_choice: singleChoice,
  multiple_choice: multipleChoice,
  dropdown,
  linear_scale: linearScale,
  rating,
  number: numberType,
  date: dateType,
} as const;

export type QuestionTypeId = keyof typeof questionTypes;
export const QUESTION_TYPE_IDS = Object.keys(questionTypes) as [QuestionTypeId, ...QuestionTypeId[]];
export const QuestionTypeIdSchema = z.enum(QUESTION_TYPE_IDS);

/** The registry entry with its concrete types erased, for code that handles any question. */
export const questionType = (id: QuestionTypeId): QuestionType<unknown, unknown, QuestionSummary> =>
  questionTypes[id] as unknown as QuestionType<unknown, unknown, QuestionSummary>;

export const QuestionSummarySchema = z.discriminatedUnion("kind", [
  TextSummarySchema,
  ChoiceSummarySchema,
  ScaleSummarySchema,
  NumberSummarySchema,
  DateSummarySchema,
]);
export type QuestionSummary = z.infer<typeof QuestionSummarySchema>;

export type { AnswerIssue } from "./types";
export type { ChoiceOption, ChoiceSummary } from "./choice";
export type { DateSummary } from "./date";
export type { NumberSummary } from "./number";
export type { ScaleSummary } from "./scale";
export type { TextSummary } from "./text";
export { MAX_OPTIONS, OptionIdSchema } from "./choice";
