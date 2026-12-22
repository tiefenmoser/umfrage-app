import type { Context } from "hono";
import type { Result } from "@k2b/stdlib";
import { ErrorResponseSchema } from "@k2b/cloud/contracts";
import { getLocale, jsonResponse, respond as respondResult, respondMessage as respondResultMessage } from "@k2b/cloud/server";
import { AnswerErrorsSchema } from "../contracts";
import { localizeResult } from "../i18n";

/**
 * Converts a service result. Refused answers carry their per-question codes as
 * `fields`, so the fill page shows each at its question.
 */
export const respond = async <T>(c: Context, result: Result<T> | Promise<Result<T>>, status?: 201) => {
  const value = localizeResult(await result, getLocale(c));
  if (!value.ok && value.error.code === "INVALID_ANSWERS" && value.error.params?.fields) {
    // The envelope of every error, with the questions' issue codes beside it.
    return c.json(
      { message: value.error.message, code: value.error.code, fields: value.error.params.fields as Record<string, string> },
      400,
    );
  }
  return respondResult(c, value, status);
};

export const respondMessage = (c: Context, result: Result<void> | Promise<Result<void>>, message: string) =>
  respondResultMessage(c, Promise.resolve(result).then((value) => localizeResult(value, getLocale(c))), message);

export const ErrorWithFieldsSchema = ErrorResponseSchema.extend({ fields: AnswerErrorsSchema.optional() });

export const authErrors = {
  401: jsonResponse(ErrorResponseSchema, "Authentication required"),
  403: jsonResponse(ErrorResponseSchema, "Access denied"),
};
export const resourceErrors = {
  400: jsonResponse(ErrorResponseSchema, "Invalid request"),
  ...authErrors,
  404: jsonResponse(ErrorResponseSchema, "Form not found"),
  500: jsonResponse(ErrorResponseSchema, "Operation failed"),
};
export const mutationErrors = {
  ...resourceErrors,
  409: jsonResponse(ErrorResponseSchema, "Form changed or is in another state"),
};

/**
 * A download produced in chunks. A failure after the first byte breaks the
 * connection, so the browser reports a failed download. Hono's `stream()` would
 * end it normally and leave a cut-off file that looks complete.
 */
export const downloadBody = (chunks: AsyncGenerator<string>): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await chunks.next();
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode(next.value));
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await chunks.return(undefined);
    },
  });
};
