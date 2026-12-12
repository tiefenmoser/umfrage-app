import { z } from "zod";
import { AccessEntrySchema, PermissionLevelSchema } from "@k2b/cloud/contracts";

export const TodoIdSchema = z.string().uuid();

export const TodoSchema = z
  .object({
    id: TodoIdSchema,
    title: z.string(),
    completed: z.boolean(),
    createdBy: z.string().uuid(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const CreateTodoSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
  })
  .strict();

export const SetTodoCompletedSchema = z
  .object({
    completed: z.boolean(),
    expectedUpdatedAt: z.string().datetime(),
  })
  .strict();

export const UpdateTodoSchema = CreateTodoSchema.extend({
  expectedUpdatedAt: z.string().datetime(),
}).strict();

export const TodoListQuerySchema = z
  .object({
    status: z.enum(["open", "completed", "all"]).default("open"),
    query: z.string().trim().max(160).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(100),
  })
  .strict();

export const TodoViewSchema = z.enum(["cards", "table"]).default("cards");

export const TodoParamSchema = z.object({ id: TodoIdSchema }).strict();
export const TodoAccessParamSchema = z
  .object({ id: TodoIdSchema, accessId: z.string().uuid() })
  .strict();

export const VisibleTodoSchema = TodoSchema.extend({
  permission: PermissionLevelSchema.exclude(["none"]),
}).strict();
export const ManagePermissionLevelSchema = PermissionLevelSchema.exclude(["none"]);

export const TodoListResponseSchema = z
  .object({
    items: z.array(VisibleTodoSchema),
    total: z.number().int().nonnegative(),
  })
  .strict();

export const TodoAccessListSchema = z.array(AccessEntrySchema);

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

export type Todo = z.infer<typeof TodoSchema>;
export type VisibleTodo = z.infer<typeof VisibleTodoSchema>;
export type TodoListResponse = z.infer<typeof TodoListResponseSchema>;
export type CreateTodo = z.infer<typeof CreateTodoSchema>;
export type TodoListQuery = z.infer<typeof TodoListQuerySchema>;
