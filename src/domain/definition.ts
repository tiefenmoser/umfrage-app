import { err, fail, ok, type Result } from "@k2b/stdlib";
import { z } from "zod";
import { formKind, FormKindIdSchema } from "./form-kinds";
import { questionType, QuestionTypeIdSchema, type AnswerIssue, type QuestionTypeId } from "./question-types";
import { hasUnreachableMinimum } from "./question-types/choice";
import { isUnanswered } from "./question-types/types";
import { storableText } from "./text";

export const DEFINITION_SCHEMA_VERSION = 1;
export const MAX_QUESTIONS = 200;
/** Serialized size of one definition. */
export const MAX_DEFINITION_BYTES = 256 * 1024;

export const QuestionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);

const QuestionShape = z
  .object({
    id: QuestionIdSchema,
    type: QuestionTypeIdSchema,
    title: z.string().overwrite(storableText).trim().min(1).max(300),
    description: z.string().overwrite(storableText).trim().max(1000).default(""),
    required: z.boolean().default(false),
    config: z.unknown(),
  })
  .strict();

/** A question whose `config` was checked against its type's schema. */
export const QuestionSchema = QuestionShape.transform((question, context) => {
  const parsed = questionType(question.type).config.safeParse(question.config ?? {});
  if (!parsed.success) {
    for (const issue of parsed.error.issues) context.addIssue({ ...issue, path: ["config", ...issue.path] } as never);
    return z.NEVER;
  }
  return { ...question, config: parsed.data as unknown };
});
export type Question = {
  id: string;
  type: QuestionTypeId;
  title: string;
  description: string;
  required: boolean;
  config: unknown;
};

export const FormDefinitionSchema = z
  .object({
    schemaVersion: z.literal(DEFINITION_SCHEMA_VERSION),
    kind: FormKindIdSchema,
    questions: z.array(QuestionSchema).max(MAX_QUESTIONS),
  })
  .strict()
  .superRefine((definition, context) => {
    const seen = new Set<string>();
    const allowed = new Set(formKind(definition.kind).questionTypes);
    definition.questions.forEach((question, index) => {
      if (seen.has(question.id)) context.addIssue({ code: "custom", path: ["questions", index, "id"], message: "Question IDs must be unique" });
      seen.add(question.id);
      if (!allowed.has(question.type)) {
        context.addIssue({ code: "custom", path: ["questions", index, "type"], message: "This kind of form does not allow the question type" });
      }
    });
  });
export type FormDefinition = { schemaVersion: typeof DEFINITION_SCHEMA_VERSION; kind: z.infer<typeof FormKindIdSchema>; questions: Question[] };

export const emptyDefinition = (kind: FormDefinition["kind"] = "survey"): FormDefinition => ({
  schemaVersion: DEFINITION_SCHEMA_VERSION,
  kind,
  questions: [],
});

/**
 * Reads a stored definition of any schema version. Each future version adds one
 * step `vN → vN+1` before the parse, so old forms and their responses stay readable.
 */
export const upcastDefinition = (stored: unknown): FormDefinition => {
  const value = stored as { schemaVersion?: unknown } | null;
  if (value?.schemaVersion !== DEFINITION_SCHEMA_VERSION) throw new Error("Unknown form definition version");
  return FormDefinitionSchema.parse(value) as FormDefinition;
};

export const definitionTooLarge = (definition: FormDefinition): boolean =>
  new TextEncoder().encode(JSON.stringify(definition)).length > MAX_DEFINITION_BYTES;

/** Why a definition cannot be published, as stable codes. */
export type PublishIssue = "no_questions" | "type_changed" | "min_exceeds_options";

/**
 * A published question keeps its type: answers already given must stay comparable. A choice
 * must be answerable with the options it has; the schema does not refuse it, so a draft or an
 * older version with such a question stays readable and can be corrected.
 */
export const publishIssues = (next: FormDefinition, previous: FormDefinition | null): PublishIssue[] => {
  const issues: PublishIssue[] = [];
  if (next.questions.length === 0) issues.push("no_questions");
  if (next.questions.some((question) => question.type === "multiple_choice" && hasUnreachableMinimum(question.config))) issues.push("min_exceeds_options");
  if (previous) {
    const before = new Map(previous.questions.map((question) => [question.id, question.type]));
    if (next.questions.some((question) => before.has(question.id) && before.get(question.id) !== question.type)) issues.push("type_changed");
  }
  return issues;
};

export type Answers = Record<string, unknown>;
export type AnswerErrors = Record<string, AnswerIssue>;

export const ANSWERS_ERROR_CODE = "INVALID_ANSWERS";

/**
 * Validates one submission against the published definition. Unanswered optional
 * questions are left out; a refused answer is reported at its question. Answers to questions
 * the definition does not have are ignored: a respondent may still hold an older version, or
 * change a response given to one.
 */
export const validateAnswers = (definition: FormDefinition, submitted: unknown): Result<{ answers: Answers; errors: AnswerErrors }> => {
  if (typeof submitted !== "object" || submitted === null || Array.isArray(submitted)) return fail(err.badInput("Answers must be an object"));
  const answers: Answers = {};
  const errors: AnswerErrors = {};
  for (const question of definition.questions) {
    const raw = (submitted as Record<string, unknown>)[question.id];
    const parsed = questionType(question.type).parseAnswer(question.config, raw);
    if (!parsed.ok) errors[question.id] = parsed.issue;
    else if (parsed.value === null || isUnanswered(parsed.value)) {
      if (question.required) errors[question.id] = "required";
    } else answers[question.id] = parsed.value;
  }
  return ok({ answers, errors });
};
