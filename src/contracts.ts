import { z } from "zod";
import { AccessEntrySchema, PermissionLevelSchema } from "@k2b/cloud/contracts";
import { FormDefinitionSchema, QuestionIdSchema } from "./domain/definition";
import { FormSummarySchema } from "./domain/evaluation";
import { FormKindIdSchema } from "./domain/form-kinds";
import { QuestionTypeIdSchema } from "./domain/question-types";
import { storableText } from "./domain/text";

export const FormIdSchema = z.string().uuid();
export const FormStatusSchema = z.enum(["draft", "open", "closed"]);
export const ResponseModeSchema = z.enum(["anonymous", "tracked"]);
/** 32 random bytes, base64url. */
export const ShareTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export type FormStatus = z.infer<typeof FormStatusSchema>;
export type ResponseMode = z.infer<typeof ResponseModeSchema>;

/** A definition as the API returns it: plain JSON, each question's `config` as its type describes it. */
export const StoredDefinitionSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: FormKindIdSchema,
    questions: z.array(
      z
        .object({
          id: QuestionIdSchema,
          type: QuestionTypeIdSchema,
          title: z.string(),
          description: z.string(),
          required: z.boolean(),
          config: z.unknown(),
        })
        .strict(),
    ),
  })
  .strict();

export const FormSchema = z
  .object({
    id: FormIdSchema,
    kind: FormKindIdSchema,
    title: z.string(),
    description: z.string(),
    status: FormStatusSchema,
    responseMode: ResponseModeSchema,
    dueAt: z.string().datetime().nullable(),
    closedAt: z.string().datetime().nullable(),
    publishedVersion: z.number().int().positive().nullable(),
    responseCount: z.number().int().nonnegative(),
    createdBy: z.string().uuid().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const VisibleFormSchema = FormSchema.extend({ permission: PermissionLevelSchema.exclude(["none"]) }).strict();
export const FormDetailSchema = VisibleFormSchema.extend({
  draft: StoredDefinitionSchema,
  /** The draft differs from the published version. */
  unpublishedChanges: z.boolean(),
  /** Question types of the published version: a published question keeps its type. */
  publishedTypes: z.record(QuestionIdSchema, QuestionTypeIdSchema),
}).strict();

export const FormListQuerySchema = z
  .object({
    status: z.enum(["all", "draft", "open", "closed"]).default("all"),
    query: z.string().overwrite(storableText).trim().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(100),
  })
  .strict();

export const FormListResponseSchema = z
  .object({
    items: z.array(VisibleFormSchema),
    total: z.number().int().nonnegative(),
  })
  .strict();

const TitleSchema = z.string().overwrite(storableText).trim().min(1).max(200);
const DescriptionSchema = z.string().overwrite(storableText).trim().max(2000);
const ExpectedSchema = z.string().datetime();

export const CreateFormSchema = z
  .object({
    title: TitleSchema,
    description: DescriptionSchema.default(""),
    responseMode: ResponseModeSchema.default("anonymous"),
    kind: FormKindIdSchema.default("survey"),
  })
  .strict();

export const UpdateFormSchema = z
  .object({
    title: TitleSchema.optional(),
    description: DescriptionSchema.optional(),
    responseMode: ResponseModeSchema.optional(),
    dueAt: z.string().datetime({ offset: true }).nullable().optional(),
    expectedUpdatedAt: ExpectedSchema,
  })
  .strict();

export const SaveDraftSchema = z.object({ definition: FormDefinitionSchema, expectedUpdatedAt: ExpectedSchema }).strict();
export const TransitionSchema = z.object({ expectedUpdatedAt: ExpectedSchema }).strict();
export const ReopenSchema = z.object({ dueAt: z.string().datetime({ offset: true }), expectedUpdatedAt: ExpectedSchema }).strict();

export const FormParamSchema = z.object({ id: FormIdSchema }).strict();
export const FormAccessParamSchema = z.object({ id: FormIdSchema, accessId: z.string().uuid() }).strict();
/**
 * Any bounded value reaches the service, which treats a malformed token like an unknown
 * or revoked one: a share link has a single unavailable state.
 */
export const TokenParamSchema = z.object({ token: z.string().min(1).max(128) }).strict();

export const ManagePermissionLevelSchema = PermissionLevelSchema.exclude(["none"]);
export const FormAccessListSchema = z.array(AccessEntrySchema);
export const GrantAccessSchema = z
  .object({
    principal: z.discriminatedUnion("type", [
      z.object({ type: z.literal("user"), userId: z.string().uuid() }).strict(),
      z.object({ type: z.literal("group"), groupId: z.string().uuid() }).strict(),
    ]),
    permission: ManagePermissionLevelSchema,
  })
  .strict();
export const UpdateAccessSchema = z.object({ permission: ManagePermissionLevelSchema }).strict();

export const ShareLinkSchema = z
  .object({
    token: ShareTokenSchema,
    /** Gateway-relative path of the fill page. */
    path: z.string(),
    createdAt: z.string().datetime(),
  })
  .strict();
export const ShareLinkStateSchema = z.object({ link: ShareLinkSchema.nullable() }).strict();

export const AnswersSchema = z.record(QuestionIdSchema, z.unknown());

export const OwnResponseSchema = z
  .object({
    answers: AnswersSchema,
    submittedAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const PublicFormSchema = z
  .object({
    title: z.string(),
    description: z.string(),
    responseMode: ResponseModeSchema,
    dueAt: z.string().datetime().nullable(),
    accepting: z.boolean(),
    definition: StoredDefinitionSchema,
    signedIn: z.boolean(),
    /** Tracked forms only: the signed-in person's own response. */
    own: OwnResponseSchema.nullable(),
  })
  .strict();

export const SubmitResponseSchema = z.object({ answers: AnswersSchema }).strict();
export const SubmitResultSchema = z
  .object({
    submittedAt: z.string().datetime(),
    /** Tracked responses stay editable until the due date. */
    editable: z.boolean(),
  })
  .strict();
export const AnswerErrorsSchema = z.record(z.string(), z.string());

export const ResultsSchema = z
  .object({
    formId: FormIdSchema,
    version: z.number().int().positive(),
    definition: StoredDefinitionSchema,
    summary: FormSummarySchema,
    computedAt: z.string().datetime(),
    /** False while the stored evaluation is missing or outdated; the summary was computed for this read. */
    final: z.boolean(),
  })
  .strict();

export const ResponsesQuerySchema = z
  .object({
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    /** Names must be asked for, as in an export. */
    respondents: z.enum(["true", "false"]).default("false"),
  })
  .strict();

/** What an export holds. Names must be asked for: a plain export never identifies anyone. */
export const ExportQuerySchema = z
  .object({
    responses: z.enum(["true", "false"]).default("true"),
    respondents: z.enum(["true", "false"]).default("false"),
  })
  .strict();

export const RespondentSchema = z.object({ userId: z.string().uuid(), displayName: z.string() }).strict();
export const ResponseRecordSchema = z
  .object({
    id: z.string().uuid(),
    version: z.number().int().positive(),
    submittedAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    /** Only in tracked forms, and only when a caller who manages the form asked for names; otherwise null. */
    respondent: RespondentSchema.nullable(),
    answers: AnswersSchema,
  })
  .strict();
export const ResponsesPageSchema = z
  .object({
    items: z.array(ResponseRecordSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();

export type Form = z.infer<typeof FormSchema>;
export type VisibleForm = z.infer<typeof VisibleFormSchema>;
export type FormDetail = z.infer<typeof FormDetailSchema>;
export type FormListQuery = z.infer<typeof FormListQuerySchema>;
export type FormListResponse = z.infer<typeof FormListResponseSchema>;
export type CreateForm = z.infer<typeof CreateFormSchema>;
export type UpdateForm = z.infer<typeof UpdateFormSchema>;
export type ShareLink = z.infer<typeof ShareLinkSchema>;
export type PublicForm = z.infer<typeof PublicFormSchema>;
export type OwnResponse = z.infer<typeof OwnResponseSchema>;
export type SubmitResult = z.infer<typeof SubmitResultSchema>;
export type Results = z.infer<typeof ResultsSchema>;
export type ResponseRecord = z.infer<typeof ResponseRecordSchema>;
export type ResponsesPage = z.infer<typeof ResponsesPageSchema>;
export type StoredDefinition = z.infer<typeof StoredDefinitionSchema>;
