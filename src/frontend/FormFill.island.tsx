import { dates } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import { Band, Bar, Button, Empty, Field, Notice, Pane, RecordHead, Text, useLocale, Workspace } from "@k2b/ui/v2";
import { createSignal, For, onMount, Show } from "solid-js";
import { apiClient } from "../api/client";
import type { PublicForm, SubmitResult } from "../contracts";
import { type FormDefinition, type Question, validateAnswers } from "../domain/definition";
import type { AnswerIssue } from "../domain/question-types";
import { messages, type Messages } from "../i18n";
import { questionTypeUi } from "./question-types";

type Props = {
  token: string;
  form: PublicForm;
  /** Where signing in leads back to this page; only for a tracked form seen without a session. */
  loginUrl: string;
  timeZone: string;
};

type Answers = Record<string, unknown>;
type Errors = Record<string, string>;

const issueLabel = (t: Messages, issue: string): string => {
  switch (issue as AnswerIssue) {
    case "required":
      return t.issueRequired;
    case "too_long":
      return t.issueTooLong;
    case "out_of_range":
      return t.issueOutOfRange;
    case "too_many":
      return t.issueTooMany;
    case "too_few":
      return t.issueTooFew;
    default:
      return t.issueInvalid;
  }
};

/** A refused request carries `fields` (question → issue) when answers need attention. */
type RefusedBody = { message?: string; fields?: Record<string, string> };

class AnswersRefused extends Error {}

/**
 * Anonymous forms keep no trace of who answered on the server. This browser
 * alone remembers that it sent a response, so it can say so next time; the
 * server never reads it.
 */
const answeredKey = (token: string) => `forms:answered:${token}`;
const readAnswered = (token: string): string | null => {
  try {
    return window.localStorage.getItem(answeredKey(token));
  } catch {
    return null;
  }
};
const rememberAnswered = (token: string, at: string) => {
  try {
    window.localStorage.setItem(answeredKey(token), at);
  } catch {
    // Private windows may refuse storage: the hint is a courtesy only.
  }
};

export default function FormFill(props: Props) {
  const locale = useLocale();
  const t = () => messages.resolve([locale()]).t;
  /** The published questions; read again when the form was published anew while this page was open. */
  const [definition, setDefinition] = createSignal(props.form.definition as FormDefinition);
  const questions = (): Question[] => definition().questions;
  const tracked = () => props.form.responseMode === "tracked";

  const [answers, setAnswers] = createSignal<Answers>({ ...(props.form.own?.answers ?? {}) });
  const [errors, setErrors] = createSignal<Errors>({});
  /** The response this person gave, on this page or before (tracked forms). */
  const [given, setGiven] = createSignal<SubmitResult | null>(
    props.form.own ? { submittedAt: props.form.own.submittedAt, editable: props.form.accepting } : null,
  );
  /** A tracked respondent changes a given response here; otherwise the page thanks them. */
  const [editing, setEditing] = createSignal(props.form.own !== null && props.form.accepting);

  const [answeredHere, setAnsweredHere] = createSignal<string | null>(null);
  // client-only: the hint exists only in this browser's storage.
  onMount(() => {
    if (!tracked()) setAnsweredHere(readAnswered(props.token));
  });

  const setAnswer = (id: string, value: unknown) => {
    setAnswers((current) => ({ ...current, [id]: value }));
    if (errors()[id]) setErrors(({ [id]: _, ...rest }) => rest);
  };

  /** Shows the questions the form has now; the answers given so far stay. */
  const refreshDefinition = async (abortSignal: AbortSignal) => {
    const response = await apiClient.public[":token"].$get({ param: { token: props.token } }, { init: { signal: abortSignal } });
    if (!response.ok) throw new Error(t().formChangedReload);
    setDefinition(((await response.json()) as PublicForm).definition as FormDefinition);
  };

  const submit = mutation.create<SubmitResult, void>({
    // A form save reads and checks its fields on every run, a retry included.
    mutation: async (_, { abortSignal }) => {
      const checked = validateAnswers(definition(), answers());
      if (!checked.ok) throw new Error(t().submitFailed);
      const found = Object.entries(checked.data.errors);
      if (found.length > 0) {
        setErrors(Object.fromEntries(found.map(([id, issue]) => [id, issueLabel(t(), issue)])));
        throw new AnswersRefused(t().answersNeedAttention({ count: found.length }));
      }
      const init = { init: { signal: abortSignal } };
      const json = { answers: checked.data.answers };
      const response = tracked() && given()
        ? await apiClient.public[":token"].responses.mine.$put({ param: { token: props.token }, json }, init)
        : await apiClient.public[":token"].responses.$post({ param: { token: props.token }, json }, init);
      if (!response.ok) {
        const body = ((await response.json().catch(() => null)) ?? {}) as RefusedBody;
        if (body.fields) {
          setErrors(Object.fromEntries(Object.entries(body.fields).map(([id, issue]) => [id, issueLabel(t(), issue)])));
          // This page checked the same answers first: the form was published again since it was opened.
          await refreshDefinition(abortSignal);
          throw new AnswersRefused(t().formChanged);
        }
        throw new Error(body.message ?? t().submitFailed);
      }
      return (await response.json()) as SubmitResult;
    },
    onSuccess: (result) => {
      if (!tracked()) {
        rememberAnswered(props.token, result.submittedAt);
        setAnsweredHere(result.submittedAt);
      }
      setErrors({});
      setGiven(result);
      setEditing(false);
    },
  });

  const formatTime = (iso: string) => dates.formatDateTime(iso, { locale: locale(), timeZone: props.timeZone });
  const showForm = () => props.form.accepting && (!given() || editing()) && (!tracked() || props.form.signedIn);

  return (
    <Workspace head={<Bar start={<RecordHead name={props.form.title} mark={{ icon: "forms" }} />} />}>
      <Pane
        label={props.form.title}
        footFixed
        foot={
          showForm() ? (
            <>
              <Show when={editing()}>
                <Button onClick={() => setEditing(false)}>{t().cancel}</Button>
              </Show>
              {/* A repeat after an unknown outcome could answer twice: the notice reports, the person decides. */}
              <Button variant="primary" mutation={submit} failed={false} action={() => submit.mutate()}>
                {given() ? t().updateResponse : t().submit}
              </Button>
            </>
          ) : undefined
        }
      >
        <Show
          when={props.form.accepting || given()}
          fallback={<Empty icon="lock" title={t().formNotAccepting} text={t().formNotAcceptingText} />}
        >
          <Show
            when={showForm()}
            fallback={
              <Show
                when={given()}
                fallback={
                  // A tracked form records who answers: without a session there is only the way to sign in.
                  <Empty
                    icon="user-check"
                    title={t().signInToAnswer}
                    text={t().signInToAnswerText}
                    action={{ label: t().signIn, icon: "login", href: props.loginUrl }}
                  />
                }
              >
                {(result) => (
                  <Empty
                    icon="circle-check"
                    tone="app"
                    title={t().thankYou}
                    text={
                      result().editable && props.form.accepting
                        ? t().thankYouEditable({ date: props.form.dueAt ? formatTime(props.form.dueAt) : t().notSet })
                        : t().thankYouText
                    }
                    action={result().editable && props.form.accepting ? { label: t().editResponse, icon: "pencil", onClick: () => setEditing(true) } : undefined}
                  />
                )}
              </Show>
            }
          >
            <Show when={props.form.description}>
              <Text>{props.form.description}</Text>
            </Show>
            <Notice tone={tracked() ? "neutral" : "note"} icon={tracked() ? "user-check" : "user-off"}>
              {tracked() ? t().fillTrackedNote : t().fillAnonymousNote}
            </Notice>
            <Show when={answeredHere()}>
              {(at) => <Notice tone="warn" icon="history">{t().answeredHere({ date: formatTime(at()) })}</Notice>}
            </Show>
            <Show when={props.form.dueAt}>{(due) => <Text type="meta">{t().openUntil({ date: formatTime(due()) })}</Text>}</Show>
            <Show when={submit.error() && !(submit.error() instanceof AnswersRefused) ? submit.error() : undefined}>
              {(error) => (
                <Notice tone="bad" title={t().submitFailed}>
                  {error().message}
                </Notice>
              )}
            </Show>
            <Show when={submit.error() instanceof AnswersRefused ? submit.error() : undefined}>
              {(error) => <Notice tone="warn">{error().message}</Notice>}
            </Show>
            <For each={questions()}>
              {(question) => {
                const ui = questionTypeUi[question.type];
                return (
                  <Band>
                    <Field
                      name={question.id}
                      label={question.title}
                      hint={question.description || undefined}
                      required={question.required}
                      optional={question.required ? undefined : t().optional}
                      error={errors()[question.id]}
                    >
                      <ui.Answer
                        question={question}
                        value={answers()[question.id]}
                        onChange={(value) => setAnswer(question.id, value)}
                        disabled={submit.loading()}
                      />
                    </Field>
                  </Band>
                );
              }}
            </For>
          </Show>
        </Show>
      </Pane>
    </Workspace>
  );
}
