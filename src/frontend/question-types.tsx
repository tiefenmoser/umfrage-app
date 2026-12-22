import { Chart } from "@k2b/ui";
import { Button, Canvas, Check, Choice, DateInput, Facts, Field, Input, List, Rating, Row, Select, Text, useLocale } from "@k2b/ui/v2";
import { For, Index, Show, type JSX } from "solid-js";
import type { Question } from "../domain/definition";
import type { ChoiceOption, ChoiceSummary, DateSummary, NumberSummary, QuestionSummary, QuestionTypeId, ScaleSummary, TextSummary } from "../domain/question-types";
import { MAX_OPTIONS } from "../domain/question-types";
import { messages, type Messages } from "../i18n";

/**
 * The browser half of each question type, keyed by the same IDs as
 * `src/domain/question-types`: its name and symbol, the editor of its
 * configuration, the control a respondent answers with and the view of its
 * evaluation. Plain components, shared by the islands.
 */
export type QuestionTypeUi = {
  icon: string;
  label: (t: Messages) => string;
  Editor?: (props: { config: unknown; onChange: (config: unknown) => void }) => JSX.Element;
  Answer: (props: { question: Question; value: unknown; onChange: (value: unknown) => void; disabled: boolean }) => JSX.Element;
  Result: (props: { question: Question; summary: QuestionSummary }) => JSX.Element;
};

const useT = () => {
  const locale = useLocale();
  return () => messages.resolve([locale()]).t;
};

const number = (value: string): number | undefined => {
  const parsed = Number(value.trim().replace(",", "."));
  return value.trim() === "" || !Number.isFinite(parsed) ? undefined : parsed;
};

const format = (locale: string, value: number | null, digits = 2) =>
  value === null ? "–" : new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value);

const newOptionId = () => `o${Math.random().toString(36).slice(2, 10)}`;

/** Height of every result chart: one row per option, at least the room of a bar chart. */
const chartHeight = (rows: number) => Math.max(200, Math.min(640, 48 + rows * 36));

// ---- Editors ----------------------------------------------------------------------------------------------------

type ChoiceConfig = { options: ChoiceOption[]; minSelected?: number; maxSelected?: number };

const OptionsEditor = (props: { config: unknown; onChange: (config: unknown) => void; multiple?: boolean }) => {
  const t = useT();
  const config = () => props.config as ChoiceConfig;
  /** With fewer options left, "at least" goes down with them: nobody could choose more than there are. */
  const setOptions = (options: ChoiceOption[]) => {
    const { minSelected } = config();
    props.onChange({ ...config(), options, ...(minSelected !== undefined ? { minSelected: Math.min(minSelected, options.length) } : {}) });
  };
  const setBound = (key: "minSelected" | "maxSelected", value: string) => {
    const { [key]: _old, ...rest } = config();
    const parsed = number(value);
    const [low, high] = key === "minSelected" ? [0, config().options.length] : [1, MAX_OPTIONS];
    props.onChange(parsed === undefined ? rest : { ...rest, [key]: Math.min(high, Math.max(low, Math.round(parsed))) });
  };
  return (
    <>
      <Index each={config().options}>
        {(option, index) => (
          <Field
            label={t().optionNumber({ number: index + 1 })}
            action={
              config().options.length > 1
                ? { label: t().removeOption, icon: "trash", onClick: () => setOptions(config().options.filter((_, at) => at !== index)) }
                : undefined
            }
          >
            <Input
              value={option().label}
              maxLength={200}
              onInput={(label) => setOptions(config().options.map((entry, at) => (at === index ? { ...entry, label } : entry)))}
            />
          </Field>
        )}
      </Index>
      <Button
        icon="plus"
        disabled={config().options.length >= MAX_OPTIONS}
        onClick={() => setOptions([...config().options, { id: newOptionId(), label: t().optionNumber({ number: config().options.length + 1 }) }])}
      >
        {t().addOption}
      </Button>
      <Show when={props.multiple}>
        <Field.Row>
          <Field label={t().minSelected} optional={t().optional}>
            <Input type="number" min={0} max={config().options.length} value={config().minSelected?.toString() ?? ""} onInput={(value) => setBound("minSelected", value)} />
          </Field>
          <Field label={t().maxSelected} optional={t().optional}>
            <Input type="number" min={1} max={MAX_OPTIONS} value={config().maxSelected?.toString() ?? ""} onInput={(value) => setBound("maxSelected", value)} />
          </Field>
        </Field.Row>
      </Show>
    </>
  );
};

const TextEditor = (limit: number) => (props: { config: unknown; onChange: (config: unknown) => void }) => {
  const t = useT();
  const config = () => props.config as { maxLength: number };
  return (
    <Field label={t().maxLength} hint={t().maxLengthHint({ limit })}>
      <Input
        type="number"
        min={1}
        max={limit}
        value={String(config().maxLength)}
        onInput={(value) => props.onChange({ maxLength: Math.min(limit, Math.max(1, Math.round(number(value) ?? limit))) })}
      />
    </Field>
  );
};

const LinearScaleEditor = (props: { config: unknown; onChange: (config: unknown) => void }) => {
  const t = useT();
  const config = () => props.config as { min: 0 | 1; max: number; minLabel?: string; maxLabel?: string };
  const label = (key: "minLabel" | "maxLabel", value: string) => {
    const { [key]: _old, ...rest } = config();
    props.onChange(value.trim() ? { ...rest, [key]: value } : rest);
  };
  return (
    <>
      <Field.Row>
        <Field label={t().scaleFrom}>
          <Select options={["0", "1"]} value={String(config().min)} onChange={(value) => props.onChange({ ...config(), min: value === "0" ? 0 : 1 })} />
        </Field>
        <Field label={t().scaleTo}>
          <Select
            options={Array.from({ length: 9 }, (_, index) => String(index + 2))}
            value={String(config().max)}
            onChange={(value) => props.onChange({ ...config(), max: Number(value) })}
          />
        </Field>
      </Field.Row>
      <Field.Row>
        <Field label={t().scaleMinLabel} optional={t().optional}>
          <Input value={config().minLabel ?? ""} maxLength={60} onInput={(value) => label("minLabel", value)} />
        </Field>
        <Field label={t().scaleMaxLabel} optional={t().optional}>
          <Input value={config().maxLabel ?? ""} maxLength={60} onInput={(value) => label("maxLabel", value)} />
        </Field>
      </Field.Row>
    </>
  );
};

const NumberEditor = (props: { config: unknown; onChange: (config: unknown) => void }) => {
  const t = useT();
  const config = () => props.config as { min?: number; max?: number; integer: boolean };
  const bound = (key: "min" | "max", value: string) => {
    const { [key]: _old, ...rest } = config();
    const parsed = number(value);
    props.onChange(parsed === undefined ? rest : { ...rest, [key]: parsed });
  };
  return (
    <>
      <Field.Row>
        <Field label={t().numberMin} optional={t().optional}>
          <Input inputMode="decimal" value={config().min?.toString() ?? ""} onInput={(value) => bound("min", value)} />
        </Field>
        <Field label={t().numberMax} optional={t().optional}>
          <Input inputMode="decimal" value={config().max?.toString() ?? ""} onInput={(value) => bound("max", value)} />
        </Field>
      </Field.Row>
      <Check label={t().wholeNumbers} checked={config().integer} onChange={(integer) => props.onChange({ ...config(), integer })} />
    </>
  );
};

// ---- Answers ----------------------------------------------------------------------------------------------------

type AnswerProps = { question: Question; value: unknown; onChange: (value: unknown) => void; disabled: boolean };

const optionsOf = (question: Question) => (question.config as ChoiceConfig).options.map((option) => ({ value: option.id, label: option.label }));

const TextAnswer = (multiline: boolean) => (props: AnswerProps) => (
  <Input
    multiline={multiline}
    rows={multiline ? 4 : undefined}
    maxLength={(props.question.config as { maxLength: number }).maxLength}
    value={typeof props.value === "string" ? props.value : ""}
    disabled={props.disabled}
    onInput={(value) => props.onChange(value)}
  />
);

type ScaleConfig = { min: number; max: number; minLabel?: string; maxLabel?: string };

/** The words an editor gave a step of a linear scale: only its two ends have any, a rating has none. */
const stepLabel = (config: ScaleConfig, step: number): string | undefined =>
  (step === config.min ? config.minLabel : step === config.max ? config.maxLabel : undefined) || undefined;

const ScaleAnswer = (props: AnswerProps) => {
  const config = () => props.question.config as ScaleConfig;
  const options = () =>
    Array.from({ length: config().max - config().min + 1 }, (_, index) => {
      const step = config().min + index;
      const words = stepLabel(config(), step);
      return { value: String(step), label: words ? `${step} – ${words}` : String(step) };
    });
  return (
    <Choice
      name={props.question.id}
      disabled={props.disabled}
      options={options()}
      value={typeof props.value === "number" ? String(props.value) : undefined}
      onChange={(value) => props.onChange(Number(value))}
    />
  );
};

// ---- Results ----------------------------------------------------------------------------------------------------

const Answered = (props: { count: number }) => {
  const t = useT();
  return <Text type="meta">{t().answeredCount({ count: props.count })}</Text>;
};

const ChoiceResult = (props: { question: Question; summary: QuestionSummary }) => {
  const t = useT();
  const summary = () => props.summary as ChoiceSummary;
  return (
    <>
      <Answered count={summary().answered} />
      <Canvas label={props.question.title} height={chartHeight(summary().counts.length)}>
        <Chart.Hbar
          style={{ height: "100%" }}
          series={[t().responses]}
          rows={summary().counts.map((entry) => ({ label: entry.label, values: [entry.count] }))}
        />
      </Canvas>
      <Show when={summary().multiple}>
        <Text type="meta">{t().multipleHint}</Text>
      </Show>
    </>
  );
};

const ScaleResult = (props: { question: Question; summary: QuestionSummary }) => {
  const t = useT();
  const locale = useLocale();
  const summary = () => props.summary as ScaleSummary;
  /** What the ends of the scale mean, under the chart: the axis has no room for words. */
  const ends = () =>
    [summary().min, summary().max].flatMap((step) => {
      const words = stepLabel(props.question.config as ScaleConfig, step);
      return words ? [`${step} – ${words}`] : [];
    });
  return (
    <>
      <Facts
        inline
        items={[
          { label: t().answered, value: String(summary().answered) },
          { label: t().average, value: format(locale(), summary().mean) },
          { label: t().median, value: format(locale(), summary().median) },
        ]}
      />
      <Canvas label={props.question.title} height={240}>
        <Chart.Bar style={{ height: "100%" }} data={summary().counts.map((count, index) => ({ label: String(summary().min + index), value: count }))} />
      </Canvas>
      <Show when={ends().length > 0}>
        <Text type="meta">{ends().join(" · ")}</Text>
      </Show>
    </>
  );
};

const NumberResult = (props: { question: Question; summary: QuestionSummary }) => {
  const t = useT();
  const locale = useLocale();
  const summary = () => props.summary as NumberSummary;
  return (
    <>
      <Facts
        inline
        items={[
          { label: t().answered, value: String(summary().answered) },
          { label: t().minimum, value: format(locale(), summary().min) },
          { label: t().average, value: format(locale(), summary().mean) },
          { label: t().median, value: format(locale(), summary().median) },
          { label: t().maximum, value: format(locale(), summary().max) },
        ]}
      />
      <Show when={summary().bins.length > 0}>
        <Canvas label={props.question.title} height={240}>
          <Chart.Bar
            style={{ height: "100%" }}
            data={summary().bins.map((bin) => ({
              label: bin.from === bin.to ? format(locale(), bin.from) : `${format(locale(), bin.from, 1)}–${format(locale(), bin.to, 1)}`,
              value: bin.count,
            }))}
          />
        </Canvas>
      </Show>
    </>
  );
};

const DateResult = (props: { question: Question; summary: QuestionSummary }) => {
  const t = useT();
  const summary = () => props.summary as DateSummary;
  return (
    <>
      <Facts
        inline
        items={[
          { label: t().answered, value: String(summary().answered) },
          { label: t().earliest, value: summary().first ?? "–" },
          { label: t().latest, value: summary().last ?? "–" },
        ]}
      />
      <Show when={summary().months.length > 0}>
        <Canvas label={props.question.title} height={240}>
          <Chart.Bar style={{ height: "100%" }} data={summary().months.map((entry) => ({ label: entry.month, value: entry.count }))} />
        </Canvas>
      </Show>
    </>
  );
};

const TextResult = (props: { question: Question; summary: QuestionSummary }) => {
  const t = useT();
  const summary = () => props.summary as TextSummary;
  return (
    <>
      <Answered count={summary().answered} />
      <Show when={summary().latest.length > 0} fallback={<Text muted>{t().noAnswers}</Text>}>
        <List label={t().latestAnswers}>
          <For each={summary().latest}>{(answer) => <Row lines={[answer]} wrapMiddle />}</For>
        </List>
        <Show when={summary().answered > summary().latest.length}>
          <Text type="meta">{t().moreInExport({ count: summary().answered - summary().latest.length })}</Text>
        </Show>
      </Show>
    </>
  );
};

export const questionTypeUi: Record<QuestionTypeId, QuestionTypeUi> = {
  short_text: { icon: "forms", label: (t) => t.typeShortText, Editor: TextEditor(500), Answer: TextAnswer(false), Result: TextResult },
  long_text: { icon: "align-left", label: (t) => t.typeLongText, Editor: TextEditor(10_000), Answer: TextAnswer(true), Result: TextResult },
  single_choice: {
    icon: "circle-dot",
    label: (t) => t.typeSingleChoice,
    Editor: (props) => <OptionsEditor {...props} />,
    Answer: (props) => (
      <Choice
        name={props.question.id}
        disabled={props.disabled}
        options={optionsOf(props.question)}
        value={typeof props.value === "string" ? props.value : undefined}
        onChange={(value) => props.onChange(value)}
      />
    ),
    Result: ChoiceResult,
  },
  multiple_choice: {
    icon: "square-check",
    label: (t) => t.typeMultipleChoice,
    Editor: (props) => <OptionsEditor {...props} multiple />,
    Answer: (props) => (
      <Choice
        multiple
        name={props.question.id}
        disabled={props.disabled}
        options={optionsOf(props.question)}
        value={Array.isArray(props.value) ? (props.value as string[]) : []}
        onChange={(values) => props.onChange(values)}
      />
    ),
    Result: ChoiceResult,
  },
  dropdown: {
    icon: "selector",
    label: (t) => t.typeDropdown,
    Editor: (props) => <OptionsEditor {...props} />,
    Answer: (props) => {
      const t = useT();
      return (
        <Select
          name={props.question.id}
          disabled={props.disabled}
          placeholder={t().choose}
          options={optionsOf(props.question)}
          value={typeof props.value === "string" ? props.value : undefined}
          onChange={(value) => props.onChange(value)}
        />
      );
    },
    Result: ChoiceResult,
  },
  linear_scale: { icon: "adjustments-horizontal", label: (t) => t.typeLinearScale, Editor: LinearScaleEditor, Answer: ScaleAnswer, Result: ScaleResult },
  rating: {
    icon: "star",
    label: (t) => t.typeRating,
    Answer: (props) => (
      <Rating
        name={props.question.id}
        disabled={props.disabled}
        value={typeof props.value === "number" ? props.value : undefined}
        onChange={(value) => props.onChange(value)}
      />
    ),
    Result: ScaleResult,
  },
  number: {
    icon: "123",
    label: (t) => t.typeNumber,
    Editor: NumberEditor,
    Answer: (props) => (
      <Input
        inputMode="decimal"
        disabled={props.disabled}
        value={typeof props.value === "number" ? String(props.value) : typeof props.value === "string" ? props.value : ""}
        onInput={(value) => props.onChange(value)}
      />
    ),
    Result: NumberResult,
  },
  date: {
    icon: "calendar",
    label: (t) => t.typeDate,
    Answer: (props) => (
      <DateInput name={props.question.id} value={typeof props.value === "string" ? props.value : undefined} onInput={(value) => props.onChange(value)} />
    ),
    Result: DateResult,
  },
};
