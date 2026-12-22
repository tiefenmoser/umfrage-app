import { fail, type Result, type ServiceError } from "@k2b/cloud/server";
import type { AnswerErrors, PublishIssue } from "../domain/definition";

/**
 * Domain failures with stable codes. `localizeError` names each in the person's
 * language; the codes themselves never change with the locale.
 */
export const formErrors = {
  changed: (): ServiceError => ({ code: "CONFLICT", message: "Form changed since it was loaded", status: 409 }),
  dueDateRequired: (): ServiceError => ({ code: "DUE_DATE_REQUIRED", message: "A due date is required to publish", status: 400 }),
  dueDatePast: (): ServiceError => ({ code: "DUE_DATE_PAST", message: "The due date must be in the future", status: 400 }),
  modeLocked: (): ServiceError => ({ code: "MODE_LOCKED", message: "The response mode cannot change once the form was published", status: 409 }),
  kindMismatch: (): ServiceError => ({ code: "BAD_INPUT", message: "The definition belongs to another kind of form", status: 400 }),
  definitionTooLarge: (): ServiceError => ({ code: "DEFINITION_TOO_LARGE", message: "The form definition is too large", status: 400 }),
  notPublishable: (issues: readonly PublishIssue[]): ServiceError => ({
    code: "NOT_PUBLISHABLE",
    message: "The form cannot be published",
    params: { issues },
    status: 400,
  }),
  wrongStatus: (): ServiceError => ({ code: "WRONG_STATUS", message: "The form is not in a state that allows this", status: 409 }),
  notAccepting: (): ServiceError => ({ code: "NOT_ACCEPTING", message: "The form no longer accepts responses", status: 409 }),
  responseLimit: (): ServiceError => ({ code: "RESPONSE_LIMIT", message: "The form accepts no further responses", status: 409 }),
  alreadyResponded: (): ServiceError => ({ code: "ALREADY_RESPONDED", message: "This account already answered the form", status: 409 }),
  notTracked: (): ServiceError => ({ code: "NOT_TRACKED", message: "Only tracked forms keep a response to edit", status: 409 }),
  resultsNotReady: (): ServiceError => ({ code: "RESULTS_NOT_READY", message: "Results are available once the form is closed", status: 409 }),
  invalidAnswers: (errors: AnswerErrors): ServiceError => ({
    code: "INVALID_ANSWERS",
    message: "Some answers need attention",
    params: { fields: errors },
    status: 400,
  }),
};

export const failWith = <T = never>(error: ServiceError): Result<T> => fail(error);

/** Thrown inside a transaction to roll it back; mapped to its `Result` outside. */
export class Rollback extends Error {
  constructor(readonly error: ServiceError) {
    super(error.message);
  }
}
