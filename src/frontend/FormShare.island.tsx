import { documentNavigate } from "@k2b/ssr/nav";
import { dates } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import { PermissionEditor } from "@k2b/cloud/access/v2";
import type { AccessEntry, Principal } from "@k2b/cloud/contracts";
import { Button, confirm, DangerZone, DateTimeInput, Dialog, Facts, Field, Notice, Pane, Section, useLocale, useToast, Workspace } from "@k2b/ui/v2";
import { createSignal, onCleanup, Show } from "solid-js";
import { apiClient } from "../api/client";
import type { FormDetail, ShareLink } from "../contracts";
import { messages } from "../i18n";
import { errorMessage, FormHead, FormsNav, statusLabel } from "./frame";

type Snapshot = { form: FormDetail; link: ShareLink | null; access: AccessEntry[] };
type Props = Snapshot & { origin: string; timeZone: string };

const ReopenDialog = (props: { form: FormDetail; timeZone: string; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => Promise<void> }) => {
  const locale = useLocale();
  const t = () => messages.resolve([locale()]).t;
  const [due, setDue] = createSignal("");
  const [error, setError] = createSignal<string | undefined>();
  const reopen = mutation.create<void, void>({
    mutation: async (_, { abortSignal }) => {
      let dueAt: string;
      try {
        dueAt = dates.zonedDateTimeToInstant(due(), props.timeZone);
      } catch {
        setError(t().invalidDate);
        throw new Error(t().invalidDate);
      }
      const response = await apiClient[":id"].reopen.$post(
        { param: { id: props.form.id }, json: { dueAt, expectedUpdatedAt: props.form.updatedAt } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await errorMessage(response, t().reopenFailed));
    },
    onSuccess: () => {
      props.onOpenChange(false);
      void props.onDone();
    },
  });
  onCleanup(() => reopen.abort());
  return (
    <Dialog
      title={t().reopenForm}
      open={props.open}
      onOpenChange={(open) => {
        if (!open) reopen.abort();
        props.onOpenChange(open);
      }}
      foot={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t().cancel}</Button>
          <Button variant="primary" mutation={reopen} action={() => reopen.mutate()} disabled={!due()} reason={t().dueDateFirst}>
            {t().reopen}
          </Button>
        </>
      }
    >
      <Field label={t().newDueDate} required hint={t().reopenHint} error={error()}>
        <DateTimeInput
          value={due()}
          timeZone={props.timeZone}
          onInput={(value) => {
            setDue(value);
            setError(undefined);
          }}
        />
      </Field>
    </Dialog>
  );
};

export default function FormShare(props: Props) {
  const locale = useLocale();
  const t = () => messages.resolve([locale()]).t;
  const toast = useToast();
  const snapshot = query.create<string, Snapshot>({
    source: () => props.form.id,
    initial: { source: props.form.id, data: { form: props.form, link: props.link, access: props.access } },
    load: async (id, { abortSignal }) => {
      const init = { init: { signal: abortSignal } };
      const formResponse = await apiClient[":id"].$get({ param: { id } }, init);
      if (!formResponse.ok) throw new Error(await errorMessage(formResponse, t().loadFailed));
      const form = (await formResponse.json()) as FormDetail;
      const canWrite = form.permission !== "read";
      const linkResponse = canWrite ? await apiClient[":id"].link.$get({ param: { id } }, init) : null;
      if (linkResponse && !linkResponse.ok) throw new Error(await errorMessage(linkResponse, t().loadFailed));
      const accessResponse = await apiClient[":id"].access.$get({ param: { id } }, init);
      if (!accessResponse.ok) throw new Error(await errorMessage(accessResponse, t().loadFailed));
      return {
        form,
        link: linkResponse ? ((await linkResponse.json()) as { link: ShareLink | null }).link : null,
        access: (await accessResponse.json()) as AccessEntry[],
      };
    },
  });
  const current = () => snapshot.data() ?? { form: props.form, link: props.link, access: props.access };
  const form = () => current().form;
  const isAdmin = () => form().permission === "admin";
  const canWrite = () => form().permission !== "read";
  const [reopening, setReopening] = createSignal(false);

  const refresh = async () => {
    try {
      await snapshot.invalidate();
    } catch {
      // The notice below offers a retry.
    }
  };

  const rotate = mutation.create<void, void>({
    mutation: async (_, { abortSignal }) => {
      const response = await apiClient[":id"].link.rotate.$post({ param: { id: form().id } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await errorMessage(response, t().rotateFailed));
    },
    onSuccess: () => {
      toast(t().linkRenewed, { status: "ok" });
      void refresh();
    },
    // One report: these deeds start from section and danger-zone actions, which show no failure themselves.
    onError: (error) => toast(error.message, { status: "bad" }),
  });

  const close = mutation.create<void, void>({
    mutation: async (_, { abortSignal }) => {
      const response = await apiClient[":id"].close.$post(
        { param: { id: form().id }, json: { expectedUpdatedAt: form().updatedAt } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await errorMessage(response, t().closeFailed));
    },
    onSuccess: () => {
      toast(t().formClosed, { status: "ok" });
      void refresh();
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });

  const remove = mutation.create<void, void>({
    mutation: async (_, { abortSignal }) => {
      const response = await apiClient[":id"].$delete({ param: { id: form().id } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await errorMessage(response, t().deleteFailed));
    },
    onSuccess: () => documentNavigate("/app/forms"),
    onError: (error) => toast(error.message, { status: "bad" }),
  });

  const accessRequest = async (response: Response | { ok: boolean; json: () => Promise<unknown> }) => {
    if (!response.ok) throw new Error(await errorMessage(response, t().changeAccessFailed));
    void refresh();
  };

  const fullLink = (link: ShareLink) => `${props.origin}${link.path}`;
  const due = () => (form().dueAt ? dates.formatDateTime(form().dueAt!, { locale: locale(), timeZone: props.timeZone }) : t().notSet);

  return (
    <Workspace sidebar={<FormsNav t={t()} />} head={<FormHead t={t()} form={form()} tab="share" />}>
      <Pane label={t().tabShare}>
        <Show when={snapshot.error()}>
          {(error) => (
            <Notice tone="bad" title={t().refreshFailed} actions={[{ label: t().retry, icon: "refresh", onClick: () => void refresh() }]}>
              {error().message}
            </Notice>
          )}
        </Show>

        <Section
          title={t().shareLink}
         
          actions={
            isAdmin() && current().link
              ? ([
                  {
                    label: t().renewLink,
                    icon: "refresh",
                    busy: rotate.loading(),
                    onClick: async () => {
                      if (await confirm({ title: t().renewLinkQuestion, description: t().renewLinkDetail, confirm: t().renewLink, danger: true })) {
                        void rotate.mutate();
                      }
                    },
                  },
                ] as const)
              : undefined
          }
        >
          <Show
            when={current().link}
            fallback={<Notice tone="note">{canWrite() ? (form().publishedVersion ? t().noLink : t().publishForLink) : t().linkForEditors}</Notice>}
          >
            {(link) => (
              <>
                <Facts items={[{ label: t().link, value: fullLink(link()), copy: fullLink(link()), mono: true }]} />
                <Notice tone={form().responseMode === "tracked" ? "neutral" : "note"} icon={form().responseMode === "tracked" ? "user-check" : "user-off"}>
                  {form().responseMode === "tracked" ? t().trackedShareNote : t().anonymousShareNote}
                </Notice>
              </>
            )}
          </Show>
        </Section>

        <Section
          title={t().status}
         
          actions={
            canWrite() && form().status === "open"
              ? ([
                  {
                    label: t().closeNow,
                    icon: "lock",
                    busy: close.loading(),
                    onClick: async () => {
                      if (await confirm({ title: t().closeQuestion, description: t().closeDetail, confirm: t().closeNow })) void close.mutate();
                    },
                  },
                ] as const)
              : canWrite() && form().status === "closed"
                ? ([{ label: t().reopen, icon: "lock-open", onClick: () => setReopening(true) }] as const)
                : undefined
          }
        >
          <Facts
            items={[
              { label: t().status, value: statusLabel(t(), form().status) },
              { label: t().dueDate, value: due() },
              { label: t().responses, value: String(form().responseCount) },
            ]}
          />
        </Section>

        <Section title={t().collaborators}>
          <PermissionEditor
            initialEntries={current().access}
            canEdit={isAdmin()}
            allowPublic={false}
            allowAuthenticated={false}
            allowServiceAccounts={false}
            grantAccess={async (principal: Principal, permission) => {
              if (principal.type !== "user" && principal.type !== "group") throw new Error(t().principalError);
              const response = await apiClient[":id"].access.$post({ param: { id: form().id }, json: { principal, permission } });
              if (!response.ok) throw new Error(await errorMessage(response, t().changeAccessFailed));
              const entry = (await response.json()) as AccessEntry;
              void refresh();
              return entry;
            }}
            updateAccess={async (accessId, permission) =>
              accessRequest(await apiClient[":id"].access[":accessId"].$patch({ param: { id: form().id, accessId }, json: { permission } }))
            }
            revokeAccess={async (accessId) => accessRequest(await apiClient[":id"].access[":accessId"].$delete({ param: { id: form().id, accessId } }))}
          />
        </Section>

        <Show when={isAdmin()}>
          <DangerZone
            label={t().dangerZone}
            items={[
              {
                title: t().deleteForm,
                text: t().deleteFormDetail,
                action: {
                  label: t().delete,
                  icon: "trash",
                  busy: remove.loading(),
                  onClick: async () => {
                    if (await confirm({ title: t().deleteQuestion({ title: form().title }), description: t().deleteFormDetail, confirm: t().delete, danger: true })) {
                      void remove.mutate();
                    }
                  },
                },
              },
            ]}
          />
        </Show>
      </Pane>
      <Show when={reopening()}>
        <ReopenDialog form={form()} timeZone={props.timeZone} open={reopening()} onOpenChange={setReopening} onDone={refresh} />
      </Show>
    </Workspace>
  );
}
