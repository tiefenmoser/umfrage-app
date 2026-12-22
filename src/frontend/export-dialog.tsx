import { importOnDemand } from "@k2b/cloud/browser/reload";
import { Button, Check, Dialog, Text } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import type { VisibleForm } from "../contracts";
import type { Messages } from "../i18n";

export type ExportChoice = { responses: boolean; respondents: boolean };

/** The address of one export; names are asked for explicitly and only together with the responses. */
export const exportHref = (formId: string, choice: ExportChoice) =>
  `/api/forms/${encodeURIComponent(formId)}/export?${new URLSearchParams({
    responses: String(choice.responses),
    respondents: String(choice.responses && choice.respondents),
  })}`;

/** Names exist only in tracked forms and are given only to people who manage the form. */
export const canExportRespondents = (form: Pick<VisibleForm, "responseMode" | "permission">) =>
  form.responseMode === "tracked" && form.permission === "admin";

const exportName = (title: string) =>
  `${
    title
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .toLowerCase()
      .slice(0, 60) || "form"
  }.json`;

/** The export of a closed form: choose what the file holds, then download it or save it to an app. */
export const ExportDialog = (props: { t: Messages; form: VisibleForm; open: boolean; onOpenChange: (open: boolean) => void }) => {
  const [responses, setResponses] = createSignal(true);
  const [respondents, setRespondents] = createSignal(false);
  const href = () => exportHref(props.form.id, { responses: responses(), respondents: respondents() });
  const change = (open: boolean) => {
    // Every export starts without names again.
    if (!open) {
      setResponses(true);
      setRespondents(false);
    }
    props.onOpenChange(open);
  };
  const save = async () => {
    const file = { name: exportName(props.form.title), content: href(), mediaType: "application/json" };
    change(false);
    // The file dialog loads only when the person saves.
    const files = await importOnDemand(() => import("@k2b/cloud/browser/files"));
    await files?.saveFiles([file]);
  };
  return (
    <Dialog
      title={props.t.exportTitle}
      meta={props.form.title}
      mark={{ icon: "file-export" }}
      open={props.open}
      onOpenChange={change}
      foot={
        <>
          <Button icon="folder-down" onClick={() => void save()}>
            {props.t.saveToFiles}
          </Button>
          <Button variant="primary" icon="download" href={href()} download>
            {props.t.downloadJson}
          </Button>
        </>
      }
    >
      <Text>{props.t.exportText}</Text>
      <Check label={props.t.exportResponses} description={props.t.exportResponsesHint} checked={responses()} onChange={setResponses} />
      <Show when={canExportRespondents(props.form)}>
        <Check
          label={props.t.exportRespondents}
          description={props.t.exportRespondentsHint}
          checked={responses() && respondents()}
          disabled={!responses()}
          onChange={setRespondents}
        />
      </Show>
    </Dialog>
  );
};
