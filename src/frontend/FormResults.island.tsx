import { Chart } from "@k2b/ui";
import { dates } from "@k2b/stdlib";
import { query } from "@k2b/stdlib/solid";
import { Button, Canvas, Cells, Empty, Failed, Notice, Pane, Section, Text, useLocale, Workspace } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { apiClient } from "../api/client";
import type { FormDetail, Results } from "../contracts";
import type { Question } from "../domain/definition";
import { messages } from "../i18n";
import { ExportDialog } from "./export-dialog";
import { errorMessage, FormHead, FormsNav } from "./frame";
import { questionTypeUi } from "./question-types";

type Props = {
  form: FormDetail;
  /** The evaluation of a closed form; null before it closed or when the server read failed. */
  results: Results | null;
  /** The server could not read the evaluation of a closed form. */
  failed: boolean;
  timeZone: string;
};

export default function FormResults(props: Props) {
  const locale = useLocale();
  const t = () => messages.resolve([locale()]).t;
  const closed = () => props.form.status === "closed";
  const [retried, setRetried] = createSignal(false);
  const results = query.create<string, Results>({
    source: () => props.form.id,
    // A failed server read keeps the query off until the person retries.
    enabled: () => closed() && (!props.failed || retried()),
    initial: props.results ? { source: props.form.id, data: props.results } : undefined,
    load: async (id, { abortSignal }) => {
      const response = await apiClient[":id"].results.$get({ param: { id } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await errorMessage(response, t().resultsFailed));
      return (await response.json()) as Results;
    },
  });

  const formatTime = (iso: string) => dates.formatDateTime(iso, { locale: locale(), timeZone: props.timeZone });
  const canExport = () => closed() && props.form.permission !== "read";
  const [exporting, setExporting] = createSignal(false);

  const questions = (data: Results): Question[] => data.definition.questions as Question[];

  return (
    <Workspace
      sidebar={<FormsNav t={t()} />}
      head={
        <FormHead
          t={t()}
          form={props.form}
          tab="results"
          end={
            <Show when={canExport()}>
              <Button icon="file-export" onClick={() => setExporting(true)}>
                {t().export}
              </Button>
            </Show>
          }
        />
      }
    >
      <Pane label={t().tabResults}>
        <Show
          when={closed()}
          fallback={
            <Empty
              icon="hourglass"
              title={props.form.status === "draft" ? t().resultsAfterPublish : t().resultsAfterDue}
              text={
                props.form.status === "open"
                  ? t().resultsOpenText({ count: props.form.responseCount, date: props.form.dueAt ? formatTime(props.form.dueAt) : t().notSet })
                  : t().resultsDraftText
              }
            />
          }
        >
          <Show
            when={results.data()}
            fallback={
              <Show when={(props.failed && !retried()) || results.error()}>
                <Failed
                  title={t().resultsFailed}
                  text={results.error()?.message ?? t().resultsFailedText}
                  onRetry={() => {
                    if (!retried()) setRetried(true);
                    else void results.invalidate();
                  }}
                />
              </Show>
            }
          >
            {(data) => (
              <>
                <Show when={results.error()}>
                  {(error) => (
                    <Notice tone="bad" title={t().refreshFailed} actions={[{ label: t().retry, icon: "refresh", onClick: () => void results.invalidate() }]}>
                      {error().message}
                    </Notice>
                  )}
                </Show>
                <Show when={!data().final}>
                  <Notice tone="note" icon="clock">
                    {t().resultsProvisional}
                  </Notice>
                </Show>

                <Cells>
                  <Cells.Cell icon="users" label={t().responses} value={String(data().summary.responses)} />
                  <Cells.Cell icon="list-check" label={t().questionsCount} value={String(questions(data()).length)} />
                  <Cells.Cell icon="calendar-check" label={t().closedAt} value={props.form.closedAt ? formatTime(props.form.closedAt) : t().notSet} />
                </Cells>

                <Show when={data().summary.timeline.length > 1}>
                  <Section title={t().responsesOverTime} meta={t().daysInTimeZone({ timeZone: data().summary.timeZone })}>
                    <Canvas label={t().responsesOverTime} height={220}>
                      <Chart.Bar style={{ height: "100%" }} data={data().summary.timeline.map((day) => ({ label: day.day, value: day.count }))} />
                    </Canvas>
                  </Section>
                </Show>

                <Show when={data().summary.responses > 0} fallback={<Empty icon="inbox" title={t().noResponses} text={t().noResponsesText} />}>
                  <For each={questions(data())}>
                    {(question) => {
                      const summary = () => data().summary.questions[question.id];
                      const ui = questionTypeUi[question.type];
                      return (
                        <Section title={question.title || t().untitledQuestion} meta={ui.label(t())}>
                          <Show when={summary()} fallback={<Text type="meta">{t().noAnswers}</Text>}>
                            {(value) => <ui.Result question={question} summary={value()} />}
                          </Show>
                        </Section>
                      );
                    }}
                  </For>
                </Show>
              </>
            )}
          </Show>
        </Show>
      </Pane>
      <Show when={canExport()}>
        <ExportDialog t={t()} form={props.form} open={exporting()} onOpenChange={setExporting} />
      </Show>
    </Workspace>
  );
}
