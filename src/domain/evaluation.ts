import { dates } from "@k2b/stdlib";
import { z } from "zod";
import type { FormDefinition } from "./definition";
import { questionType, QuestionSummarySchema } from "./question-types";
import type { Accumulator } from "./question-types/types";

/** Days the response timeline keeps; the newest ones win. */
export const TIMELINE_DAYS = 366;

export const FormSummarySchema = z
  .object({
    responses: z.number().int().nonnegative(),
    questions: z.record(z.string(), QuestionSummarySchema),
    timeline: z.array(z.object({ day: z.string(), count: z.number().int().nonnegative() }).strict()).max(TIMELINE_DAYS),
    /** The zone whose calendar days the timeline counts; evaluations stored before it was recorded used UTC. */
    timeZone: z.string().default("UTC"),
  })
  .strict();
export type FormSummary = z.infer<typeof FormSummarySchema>;

/**
 * Evaluates responses one at a time against the latest published definition.
 * Answers to questions that version no longer has are skipped; the memory each
 * question needs is bounded by its type and the response limit of a form. The
 * timeline counts calendar days in `timeZone`.
 */
export const createEvaluation = (definition: FormDefinition, timeZone: string) => {
  const accumulators = new Map<string, Accumulator<unknown>>(
    definition.questions.map((question) => [question.id, questionType(question.type).accumulate(question.config)]),
  );
  const days = new Map<string, number>();
  let responses = 0;
  return {
    add: (answers: Record<string, unknown>, submittedAt: string) => {
      responses += 1;
      const day = dates.formatDateKey(submittedAt, { timeZone });
      days.set(day, (days.get(day) ?? 0) + 1);
      for (const [id, accumulator] of accumulators) {
        if (id in answers) accumulator.add(answers[id]);
      }
    },
    finish: (): FormSummary => ({
      responses,
      questions: Object.fromEntries([...accumulators].map(([id, accumulator]) => [id, QuestionSummarySchema.parse(accumulator.finish())])),
      timeline: [...days.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(-TIMELINE_DAYS)
        .map(([day, count]) => ({ day, count })),
      timeZone,
    }),
  };
};
