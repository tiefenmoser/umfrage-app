import { dates } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import {
  Button,
  Check,
  Choice,
  createDraft,
  DateTimeInput,
  Dialog,
  Empty,
  Facts,
  Failed,
  Field,
  Input,
  Menu,
  Notice,
  Pane,
  Section,
  Select,
  UnsavedBar,
  useLocale,
  Workspace,
} from "@k2b/ui/v2";
import { createSignal, Index, onCleanup, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { apiClient } from "../api/client";
import type { FormDetail, ResponseMode } from "../contracts";
import { DEFINITION_SCHEMA_VERSION, MAX_QUESTIONS, publishIssues, type Question } from "../domain/definition";
import { formKind } from "../domain/form-kinds";
import { questionTypes, type QuestionTypeId } from "../domain/question-types";
import { messages, type Messages } from "../i18n";
import { errorMessage, FormHead, FormsNav, statusLabel } from "./frame";
import { questionTypeUi } from "./question-types";

type Props = { form: FormDetail; timeZone: string };
type Values = { questions: Question[] };

const newQuestionId = () => `q${Math.random().toString(36).slice(2, 10)}`;

/** A new question of a type, with option names in the person's language. */
const newQuestion = (t: Messages, type: QuestionTypeId): Question => {
  const config = questionTypes[type].defaultConfig() as Record<string, unknown>;
  if (Array.isArray(config.options)) {
    config.options = (config.options as { id: string }[]).map((option, index) => ({ ...option, label: t.optionNumber({ number: index + 1 }) }));
  }
  return { id: newQuestionId(), type, title: "", description: "", required: false, config };
};

const move = <T,>(list: readonly T[], from: number, to: number): T[] => {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
};

/** Title, description, due date and response mode: saved at once from their dialog. */
const SettingsDialog = (props: { form: FormDetail; timeZone: string; open: boolean; onOpenChange: (open: boolean) => void; onSaved: () => Promise<void> }) => {
  const locale = useLocale();
  const t = () => messages.resolve([locale()]).t;
  const [title, setTitle] = createSignal(props.form.title);
  const [description, setDescription] = createSignal(props.form.description);
  const [mode, setMode] = createSignal<ResponseMode>(props.form.responseMode);
  const [due, setDue] = createSignal(props.form.dueAt ? dates.instantToZonedInput(props.form.dueAt, props.timeZone) : "");
  const [dueError, setDueError] = createSignal<string | undefined>();
  const save = mutation.create<void, void>({
    mutation: async (_, { abortSignal }) => {
      let dueAt: string | null = null;
      if (due()) {
        try {
          dueAt = dates.zonedDateTimeToInstant(due(), props.timeZone);
        } catch {
          setDueError(t().invalidDate);
          throw new Error(t().invalidDate);
        }
      }
      const response = await apiClient[":id"].$patch(
        {
          param: { id: props.form.id },
          json: {
            title: title().trim(),
            description: description().trim(),
            ...(mode() !== props.form.responseMode ? { responseMode: mode() } : {}),
            ...((dueAt ?? null) !== props.form.dueAt ? { dueAt } : {}),
            expectedUpdatedAt: props.form.updatedAt,
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await errorMessage(response, t().saveFailed));
    },
    onSuccess: () => {
      props.onOpenChange(false);
      void props.onSaved();
    },
  });
  onCleanup(() => save.abort());
  const locked = () => props.form.publishedVersion !== null;
  return (
    <Dialog
      title={t().formSettings}
      open={props.open}
      onOpenChange={(open) => {
        if (!open) save.abort();
        props.onOpenChange(open);
      }}
      foot={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t().cancel}</Button>
          <Button variant="primary" mutation={save} action={() => save.mutate()} disabled={!title().trim()} reason={t().requiredField}>
            {t().save}
          </Button>
        </>
      }
    >
      <Field label={t().title} required>
        <Input value={title()} maxLength={200} onInput={setTitle} />
      </Field>
      <Field label={t().description} optional={t().optional}>
        <Input multiline rows={2} value={description()} maxLength={2000} onInput={setDescription} />
      </Field>
      <Field label={t().dueDate} hint={t().dueDateHint} error={dueError()}>
        <DateTimeInput
          value={due()}
          timeZone={props.timeZone}
          onInput={(value) => {
            setDue(value);
            setDueError(undefined);
          }}
        />
      </Field>
      <Field label={t().responseMode} hint={locked() ? t().modeLockedHint : t().responseModeHint}>
        <Choice
          name="responseMode"
          cards
          disabled={locked()}
          value={mode()}
          onChange={(value) => setMode(value === "tracked" ? "tracked" : "anonymous")}
          options={[
            { value: "anonymous", label: t().modeAnonymous, meta: t().modeAnonymousHint },
            { value: "tracked", label: t().modeTracked, meta: t().modeTrackedHint },
          ]}
        />
      </Field>
    </Dialog>
  );
};

export default function FormEditor(props: Props) {
  const locale = useLocale();
  const t = () => messages.resolve([locale()]).t;
  const detail = query.create<string, FormDetail>({
    source: () => props.form.id,
    initial: { source: props.form.id, data: props.form },
    load: async (id, { abortSignal }) => {
      const response = await apiClient[":id"].$get({ param: { id } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await errorMessage(response, t().loadFailed));
      return (await response.json()) as FormDetail;
    },
  });
  const form = () => detail.data() ?? props.form;
  const canEdit = () => form().permission !== "read";
  const draft = createDraft<Values>({ questions: props.form.draft.questions as Question[] });
  const questions = () => draft.value().questions;
  const setQuestions = (next: Question[]) => draft.set("questions", next);
  const update = (index: number, patch: Partial<Question>) => setQuestions(questions().map((question, at) => (at === index ? { ...question, ...patch } : question)));
  const [showErrors, setShowErrors] = createSignal(false);
  const [settingsOpen, setSettingsOpen] = createSignal(false);

  const refresh = async () => {
    try {
      await detail.invalidate();
    } catch {
      // The query shows its own failure with a retry.
    }
  };

  const save = mutation.create<FormDetail, void>({
    mutation: async (_, { abortSignal }) => {
      const current = draft.value();
      if (current.questions.some((question) => !question.title.trim())) {
        setShowErrors(true);
        throw new Error(t().questionTitlesMissing);
      }
      const response = await apiClient[":id"].definition.$put(
        {
          param: { id: form().id },
          json: {
            definition: { schemaVersion: DEFINITION_SCHEMA_VERSION, kind: form().kind, questions: current.questions },
            expectedUpdatedAt: form().updatedAt,
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await errorMessage(response, t().saveFailed));
      return (await response.json()) as FormDetail;
    },
  });

  const publish = mutation.create<void, void>({
    mutation: async (_, { abortSignal }) => {
      const response = await apiClient[":id"].publish.$post(
        { param: { id: form().id }, json: { expectedUpdatedAt: form().updatedAt } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await errorMessage(response, t().publishFailed));
    },
    onSuccess: () => void refresh(),
  });

  const publishBlocked = (): string | undefined => {
    if (draft.dirty()) return t().saveFirst;
    if (form().status === "closed") return t().closedNoPublish;
    if (questions().length === 0) return t().addQuestionFirst;
    if (publishIssues({ schemaVersion: DEFINITION_SCHEMA_VERSION, kind: form().kind, questions: questions() }, null).includes("min_exceeds_options")) {
      return t().minExceedsOptions;
    }
    if (!form().dueAt) return t().dueDateFirst;
    if (form().status === "open" && !form().unpublishedChanges) return t().nothingToPublish;
    return undefined;
  };

  const allowedTypes = () => formKind(form().kind).questionTypes;
  const addMenu = () =>
    allowedTypes().map((type) => ({
      label: questionTypeUi[type].label(t()),
      icon: questionTypeUi[type].icon,
      onClick: () => setQuestions([...questions(), newQuestion(t(), type)]),
    }));

  const facts = () => [
    { label: t().status, value: statusLabel(t(), form().status) },
    { label: t().responseMode, value: form().responseMode === "tracked" ? t().modeTracked : t().modeAnonymous },
    { label: t().dueDate, value: form().dueAt ? dates.formatDateTime(form().dueAt!, { locale: locale(), timeZone: props.timeZone }) : t().notSet },
    { label: t().responses, value: String(form().responseCount) },
  ];

  return (
    <Workspace
      sidebar={<FormsNav t={t()} />}
      head={
        <FormHead
          t={t()}
          form={form()}
          tab="questions"
          end={
            <Show when={canEdit() && form().status !== "closed"}>
              <Button
                variant="primary"
                floats
                icon="send"
                mutation={publish}
                action={() => publish.mutate()}
                disabled={publishBlocked() !== undefined}
                reason={publishBlocked()}
              >
                {form().status === "open" ? t().publishChanges : t().publish}
              </Button>
            </Show>
          }
        />
      }
      primary={canEdit() && form().status !== "closed" ? { label: form().status === "open" ? t().publishChanges : t().publish, icon: "send", onClick: () => void publish.mutate(), disabled: publishBlocked() !== undefined, reason: publishBlocked() } : undefined}
    >
      <Pane.Split>
        <Pane label={t().tabQuestions}>
          <Show when={detail.error()}>
            {(error) => (
              <Notice tone="bad" title={t().refreshFailed} actions={[{ label: t().retry, icon: "refresh", onClick: () => void refresh() }]}>
                {error().message}
              </Notice>
            )}
          </Show>
          <Show when={form().status === "open" && form().unpublishedChanges && !draft.dirty()}>
            <Notice tone="warn" title={t().unpublishedTitle}>
              {t().unpublishedText}
            </Notice>
          </Show>
          <Show when={!canEdit()}>
            <Notice tone="neutral">{t().readOnlyForm}</Notice>
          </Show>
          <Show
            when={questions().length > 0}
            fallback={<Empty icon="list-details" text={t().noQuestions} />}
          >
            {/* Index keeps each section mounted while its fields change, so the focus stays in the field. */}
            <Index each={questions()}>
              {(question, index) => {
                const ui = () => questionTypeUi[question().type];
                const typeLocked = () => form().publishedTypes[question().id] !== undefined;
                return (
                  <Section
                    icon={ui().icon}
                    title={`${index + 1}. ${question().title.trim() || t().untitledQuestion}`}
                    actions={
                      canEdit()
                        ? [
                            {
                              label: t().questionActions,
                              icon: "dots",
                              items: [
                                { label: t().moveUp, icon: "arrow-up", disabled: index === 0, onClick: () => setQuestions(move(questions(), index, index - 1)) },
                                {
                                  label: t().moveDown,
                                  icon: "arrow-down",
                                  disabled: index === questions().length - 1,
                                  onClick: () => setQuestions(move(questions(), index, index + 1)),
                                },
                                {
                                  label: t().duplicate,
                                  icon: "copy",
                                  disabled: questions().length >= MAX_QUESTIONS,
                                  onClick: () => {
                                    const next = [...questions()];
                                    next.splice(index + 1, 0, { ...structuredClone(question()), id: newQuestionId() });
                                    setQuestions(next);
                                  },
                                },
                                "separator",
                                { label: t().removeQuestion, icon: "trash", danger: true, onClick: () => setQuestions(questions().filter((_, at) => at !== index)) },
                              ],
                            },
                          ]
                        : undefined
                    }
                  >
                    <Field label={t().question} required error={showErrors() && !question().title.trim() ? t().requiredField : undefined}>
                      <Input value={question().title} maxLength={300} disabled={!canEdit()} onInput={(title) => update(index, { title })} />
                    </Field>
                    <Field label={t().description} optional={t().optional}>
                      <Input multiline rows={1} value={question().description} maxLength={1000} disabled={!canEdit()} onInput={(description) => update(index, { description })} />
                    </Field>
                    <Field.Row>
                      <Field label={t().questionType} hint={typeLocked() ? t().typeLockedHint : undefined}>
                        <Select
                          disabled={!canEdit() || typeLocked()}
                          options={allowedTypes().map((type) => ({ value: type, label: questionTypeUi[type].label(t()) }))}
                          value={question().type}
                          onChange={(value) => {
                            const type = value as QuestionTypeId;
                            if (type !== question().type) update(index, { type, config: newQuestion(t(), type).config });
                          }}
                        />
                      </Field>
                      <Field label={null}>
                        <Check label={t().required} switch checked={question().required} disabled={!canEdit()} onChange={(required) => update(index, { required })} />
                      </Field>
                    </Field.Row>
                    <Show when={canEdit() ? ui().Editor : undefined}>
                      {(editor) => <Dynamic component={editor()} config={question().config} onChange={(config: unknown) => update(index, { config })} />}
                    </Show>
                  </Section>
                );
              }}
            </Index>
          </Show>
          <Show when={canEdit()}>
            <Menu label={t().addQuestion} icon="plus" disabled={questions().length >= MAX_QUESTIONS} items={addMenu()}>
              {t().addQuestion}
            </Menu>
          </Show>
          <Show when={canEdit()}>
            <UnsavedBar
              draft={draft}
              onSave={async () => {
                const sent = draft.value();
                if ((await save.mutate()) !== "success") throw save.error() ?? new Error(t().saveFailed);
                const stored = save.data();
                if (stored) draft.saved({ questions: stored.draft.questions as Question[] }, sent);
                setShowErrors(false);
                await refresh();
              }}
            />
          </Show>
        </Pane>
        <Pane side label={t().formSettings} width={{ fixed: 320 }}>
          <Section
            title={t().formSettings}
            actions={canEdit() ? [{ label: t().edit, icon: "pencil", onClick: () => setSettingsOpen(true) }] : undefined}
          >
            <Show when={form().description}>
              <Facts items={[{ label: t().description, value: form().description }]} />
            </Show>
            <Facts items={facts()} />
          </Section>
          <Show when={detail.error() && !detail.data()}>
            <Failed text={t().loadFailed} onRetry={() => void refresh()} />
          </Show>
        </Pane>
      </Pane.Split>
      <Show when={settingsOpen()}>
        <SettingsDialog form={form()} timeZone={props.timeZone} open={settingsOpen()} onOpenChange={setSettingsOpen} onSaved={refresh} />
      </Show>
    </Workspace>
  );
}
