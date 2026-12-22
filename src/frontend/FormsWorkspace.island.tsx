import { documentNavigate } from "@k2b/ssr/nav";
import { dates } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import { Button, Choice, Dialog, Empty, Field, Input, List, Pane, Row, StatusRow, useLocale, Workspace } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "../api/client";
import type { ResponseMode, VisibleForm } from "../contracts";
import { messages, type Messages } from "../i18n";
import { errorMessage, formHref, FormsNav, statusLabel, type ListView } from "./frame";

type Props = {
  items: VisibleForm[];
  total: number;
  view: ListView;
  /** `?new=1`: the create dialog opens at once, as from a form's sidebar. */
  openCreate: boolean;
  timeZone: string;
};

const viewTitle = (t: Messages, view: ListView) =>
  view === "draft" ? t.drafts : view === "open" ? t.openForms : view === "closed" ? t.closedForms : t.allForms;

/** The second line of a row: the state, the due date and the answers so far. */
const describe = (t: Messages, form: VisibleForm, locale: string, timeZone: string) => {
  const parts = [statusLabel(t, form.status), form.responseMode === "tracked" ? t.modeTracked : t.modeAnonymous];
  if (form.dueAt) parts.push(t.dueOn({ date: dates.formatDateTime(form.dueAt, { locale, timeZone }) }));
  parts.push(t.responsesCount({ count: form.responseCount }));
  return parts.join(" · ");
};

const CreateDialog = (props: { open: boolean; onOpenChange: (open: boolean) => void }) => {
  const locale = useLocale();
  const t = () => messages.resolve([locale()]).t;
  const [title, setTitle] = createSignal("");
  const [description, setDescription] = createSignal("");
  const [mode, setMode] = createSignal<ResponseMode>("anonymous");
  const [titleError, setTitleError] = createSignal<string | undefined>();
  const create = mutation.create<string, void>({
    // A form save takes no variables: it reads and checks the fields each time it runs.
    mutation: async (_, { abortSignal }) => {
      const value = title().trim();
      if (!value) {
        setTitleError(t().requiredField);
        throw new Error(t().requiredField);
      }
      const response = await apiClient.index.$post(
        { json: { title: value, description: description().trim(), responseMode: mode(), kind: "survey" } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await errorMessage(response, t().createFailed));
      return (await response.json()).id;
    },
    // The new form opens in its editor; the list is left behind.
    onSuccess: (id) => documentNavigate(formHref(id)),
  });
  onCleanup(() => create.abort());
  const close = () => {
    create.abort();
    props.onOpenChange(false);
  };
  return (
    <Dialog
      title={t().newForm}
      mark={{ icon: "forms" }}
      open={props.open}
      onOpenChange={(open) => (open ? props.onOpenChange(true) : close())}
      foot={
        <>
          <Button onClick={close}>{t().cancel}</Button>
          <Button variant="primary" mutation={create} action={() => create.mutate()}>
            {t().create}
          </Button>
        </>
      }
    >
      <Field label={t().title} required error={titleError()}>
        <Input
          value={title()}
          maxLength={200}
          placeholder={t().titlePlaceholder}
          onInput={(value) => {
            setTitle(value);
            setTitleError(undefined);
          }}
        />
      </Field>
      <Field label={t().description} optional={t().optional}>
        <Input multiline rows={2} value={description()} maxLength={2000} onInput={setDescription} />
      </Field>
      <Field label={t().responseMode} hint={t().responseModeHint}>
        <Choice
          name="responseMode"
          cards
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

export default function FormsWorkspace(props: Props) {
  const locale = useLocale();
  const t = () => messages.resolve([locale()]).t;
  const [creating, setCreating] = createSignal(props.openCreate);
  return (
    <Workspace
      sidebar={<FormsNav t={t()} current={props.view} onCreate={() => setCreating(true)} />}
      primary={{ label: t().newForm, icon: "plus", onClick: () => setCreating(true) }}
    >
      <Pane label={viewTitle(t(), props.view)} status={<StatusRow lead={t().formsCount({ count: props.total })} />}>
        <Show
          when={props.items.length > 0}
          fallback={
            <Empty
              icon="forms"
              text={props.view === "all" ? t().emptyAll : t().emptyView}
              action={props.view === "all" ? { label: t().newForm, icon: "plus", onClick: () => setCreating(true) } : undefined}
            />
          }
        >
          {/* k2b-ui gap: the list shows the newest 100 forms of the view; a paged VirtualList follows once lists grow past that. */}
          <List label={viewTitle(t(), props.view)}>
            <For each={props.items}>
              {(form) => (
                <Row
                  icon="forms"
                  lines={[form.title, describe(t(), form, locale(), props.timeZone)]}
                  state={form.status === "open" ? { status: "app", label: t().statusOpen } : undefined}
                  href={formHref(form.id, form.status === "closed" ? "results" : "questions")}
                />
              )}
            </For>
          </List>
        </Show>
      </Pane>
      <CreateDialog open={creating()} onOpenChange={setCreating} />
    </Workspace>
  );
}
