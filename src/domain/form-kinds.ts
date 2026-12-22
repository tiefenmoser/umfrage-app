import { z } from "zod";
import { QUESTION_TYPE_IDS, type QuestionTypeId } from "./question-types";

/**
 * A kind of form decides which questions it may hold and, later, how it is
 * evaluated beyond the per-question summaries (a quiz's score, a poll's public
 * result, a registration's capacity). A new kind is one entry here; stored
 * forms keep their `kind`, so nothing migrates.
 */
export type FormKind = {
  id: string;
  questionTypes: readonly QuestionTypeId[];
};

export const formKinds = {
  survey: { id: "survey", questionTypes: QUESTION_TYPE_IDS },
} as const satisfies Record<string, FormKind>;

export type FormKindId = keyof typeof formKinds;
export const FORM_KIND_IDS = Object.keys(formKinds) as [FormKindId, ...FormKindId[]];
export const FormKindIdSchema = z.enum(FORM_KIND_IDS);

export const formKind = (id: FormKindId): FormKind => formKinds[id];
