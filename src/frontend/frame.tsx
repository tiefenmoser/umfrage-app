import { Bar, Chip, Inline, Nav, RecordHead, Tabs } from "@k2b/ui/v2";
import type { JSX } from "solid-js";
import type { FormStatus, VisibleForm } from "../contracts";
import type { Messages } from "../i18n";

export type ListView = "all" | "draft" | "open" | "closed";
export type FormTab = "questions" | "share" | "results";

export const listHref = (view: ListView) => (view === "all" ? "/app/forms" : `/app/forms?status=${view}`);
export const formHref = (id: string, tab: FormTab = "questions") =>
  `/app/forms/${encodeURIComponent(id)}${tab === "questions" ? "" : `/${tab}`}`;

export const statusLabel = (t: Messages, status: FormStatus) =>
  status === "draft" ? t.statusDraft : status === "open" ? t.statusOpen : t.statusClosed;

/** A state on its own is its word with a dot: open forms wait for answers, closed ones are done. */
export const StatusChip = (props: { t: Messages; status: FormStatus }) => (
  <Chip status={props.status === "open" ? "running" : props.status === "closed" ? "ok" : "neutral"} quiet>
    {statusLabel(props.t, props.status)}
  </Chip>
);

/**
 * The app's sidebar on every screen. Creating a form opens its dialog on the
 * list; from a form's pages the entry leads there.
 */
export const FormsNav = (props: { t: Messages; current?: ListView; onCreate?: () => void }) => {
  const item = (view: ListView, label: string, icon: string) => ({ label, icon, href: listHref(view), current: props.current === view });
  return (
    <Nav
      title={props.t.appName}
      icon="forms"
      primary={props.onCreate ? { label: props.t.newForm, icon: "plus", onClick: props.onCreate } : { label: props.t.newForm, icon: "plus", href: "/app/forms?new=1" }}
      groups={[
        {
          items: [
            item("all", props.t.allForms, "list"),
            item("draft", props.t.drafts, "pencil"),
            item("open", props.t.openForms, "player-play"),
            item("closed", props.t.closedForms, "circle-check"),
          ],
        },
      ]}
    />
  );
};

/** The head of one form: its name and state, the tabs of its pages and the page's own deed. */
export const FormHead = (props: { t: Messages; form: VisibleForm; tab: FormTab; end?: JSX.Element }) => (
  <Bar
    start={
      <Inline>
        <RecordHead name={props.form.title} mark={{ icon: "forms" }} />
        <Tabs
          label={props.t.formPages}
          items={[
            { label: props.t.tabQuestions, href: formHref(props.form.id), current: props.tab === "questions" },
            { label: props.t.tabShare, href: formHref(props.form.id, "share"), current: props.tab === "share" },
            { label: props.t.tabResults, href: formHref(props.form.id, "results"), current: props.tab === "results" },
          ]}
        />
      </Inline>
    }
    end={props.end}
  />
);

/** The error message of a refused request, or the fallback. */
export const errorMessage = async (response: { json: () => Promise<unknown> }, fallback: string): Promise<string> => {
  const body = (await response.json().catch(() => null)) as { message?: string } | null;
  return body?.message ?? fallback;
};
