import type { z } from "zod";

/** Why one answer was refused. Codes stay locale-independent; the UI names them. */
export type AnswerIssue = "required" | "invalid" | "too_long" | "out_of_range" | "too_many" | "too_few";

export type ParsedAnswer<A> = { ok: true; value: A | null } | { ok: false; issue: Exclude<AnswerIssue, "required"> };

/** Collects the answers of one question during an evaluation, in bounded memory. */
export type Accumulator<S> = {
  /** A stored answer; values the current configuration no longer accepts are skipped. */
  add(answer: unknown): void;
  finish(): S;
};

/**
 * One kind of question. Plain data and functions only: the service validates and
 * evaluates with it, and the browser registry adds the editor, input and result
 * view under the same `id`.
 */
export type QuestionType<C, A, S> = {
  id: string;
  config: z.ZodType<C>;
  defaultConfig: () => C;
  /** Parses a submitted value. `undefined`, `null`, `""` and `[]` mean "not answered". */
  parseAnswer: (config: C, value: unknown) => ParsedAnswer<A>;
  accumulate: (config: C) => Accumulator<S>;
  summary: z.ZodType<S>;
};

export const defineQuestionType = <C, A, S>(type: QuestionType<C, A, S>): QuestionType<C, A, S> => type;

export const isUnanswered = (value: unknown): boolean =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

/** Median of a sorted copy; `null` for no values. */
export const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

export const mean = (values: readonly number[]): number | null =>
  values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
