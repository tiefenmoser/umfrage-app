import { describe, expect, test } from "bun:test";
import {
  definitionTooLarge,
  FormDefinitionSchema,
  publishIssues,
  upcastDefinition,
  validateAnswers,
  type FormDefinition,
  type Question,
} from "../src/domain/definition";
import { createEvaluation, FormSummarySchema } from "../src/domain/evaluation";
import { storableText } from "../src/domain/text";
import { formKind } from "../src/domain/form-kinds";
import { QUESTION_TYPE_IDS, questionTypes } from "../src/domain/question-types";
import { binNumbers } from "../src/domain/question-types/number";

const options = [
  { id: "a", label: "Alpha" },
  { id: "b", label: "Beta" },
  { id: "c", label: "Gamma" },
];

const question = (id: string, type: Question["type"], config: unknown, required = false): Question => ({
  id,
  type,
  title: id,
  description: "",
  required,
  config,
});

const definition = (...questions: Question[]): FormDefinition =>
  FormDefinitionSchema.parse({ schemaVersion: 1, kind: "survey", questions }) as FormDefinition;

const form = definition(
  question("name", "short_text", { maxLength: 20 }, true),
  question("notes", "long_text", { maxLength: 100 }),
  question("pick", "single_choice", { options }),
  question("many", "multiple_choice", { options, minSelected: 1, maxSelected: 2 }),
  question("drop", "dropdown", { options }),
  question("scale", "linear_scale", { min: 1, max: 5 }),
  question("stars", "rating", { max: 5 }),
  question("count", "number", { min: 0, max: 100, integer: true }),
  question("day", "date", {}),
);

const issues = (answers: Record<string, unknown>) => {
  const result = validateAnswers(form, answers);
  if (!result.ok) throw new Error(result.error.message);
  return result.data.errors;
};

describe("question types", () => {
  test("every type of the survey kind has a valid default configuration", () => {
    for (const id of QUESTION_TYPE_IDS) {
      const type = questionTypes[id];
      expect(type.config.safeParse(type.defaultConfig()).success).toBe(true);
    }
    expect(formKind("survey").questionTypes).toEqual(QUESTION_TYPE_IDS);
  });

  test("a definition rejects a configuration that does not fit its type", () => {
    const parsed = FormDefinitionSchema.safeParse({
      schemaVersion: 1,
      kind: "survey",
      questions: [question("pick", "single_choice", { options: [] })],
    });
    expect(parsed.success).toBe(false);
  });

  test("a definition rejects duplicate question ids", () => {
    const parsed = FormDefinitionSchema.safeParse({
      schemaVersion: 1,
      kind: "survey",
      questions: [question("same", "short_text", { maxLength: 10 }), question("same", "long_text", { maxLength: 10 })],
    });
    expect(parsed.success).toBe(false);
  });

  test("an unknown schema version is not upcast", () => {
    expect(() => upcastDefinition({ schemaVersion: 99, kind: "survey", questions: [] })).toThrow();
    expect(upcastDefinition({ schemaVersion: 1, kind: "survey", questions: [] }).questions).toEqual([]);
  });

  test("a definition far beyond the size limit is too large", () => {
    const long = "x".repeat(200);
    const big = {
      schemaVersion: 1,
      kind: "survey",
      questions: Array.from({ length: 200 }, (_, index) => ({ ...question(`q${index}`, "short_text", { maxLength: 10 }), title: long, description: long.repeat(8) })),
    } as FormDefinition;
    expect(definitionTooLarge(big)).toBe(true);
    expect(definitionTooLarge(form)).toBe(false);
  });
});

describe("validateAnswers", () => {
  test("accepts a complete, valid submission and normalizes it", () => {
    const result = validateAnswers(form, {
      name: "  Ada   Lovelace ",
      pick: "b",
      many: ["a", "c"],
      drop: "a",
      scale: 3,
      stars: 5,
      count: "42",
      day: "2026-12-21",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.errors).toEqual({});
    expect(result.data.answers).toEqual({
      name: "Ada Lovelace",
      pick: "b",
      many: ["a", "c"],
      drop: "a",
      scale: 3,
      stars: 5,
      count: 42,
      day: "2026-12-21",
    });
  });

  test("leaves unanswered optional questions out", () => {
    const result = validateAnswers(form, { name: "Ada", notes: "   ", many: ["a"] });
    expect(result.ok && result.data.answers).toEqual({ name: "Ada", many: ["a"] });
  });

  test("reports each issue at its question", () => {
    expect(issues({})).toEqual({ name: "required" });
    expect(issues({ name: "x".repeat(21) }).name).toBe("too_long");
    expect(issues({ name: "Ada", pick: "zzz" }).pick).toBe("invalid");
    expect(issues({ name: "Ada", many: ["a", "b", "c"] }).many).toBe("too_many");
    expect(issues({ name: "Ada", scale: 9 }).scale).toBe("out_of_range");
    expect(issues({ name: "Ada", stars: 0 }).stars).toBeDefined();
    expect(issues({ name: "Ada", count: 101 }).count).toBe("out_of_range");
    expect(issues({ name: "Ada", count: 1.5 }).count).toBe("invalid");
    expect(issues({ name: "Ada", day: "2026-02-30" }).day).toBe("invalid");
  });

  test("refuses fewer choices than the minimum", () => {
    const strict = definition(question("many", "multiple_choice", { options, minSelected: 2 }, true));
    const result = validateAnswers(strict, { many: ["a"] });
    expect(result.ok && result.data.errors.many).toBe("too_few");
  });

  test("drops answers to questions the form no longer has", () => {
    const result = validateAnswers(form, { name: "Ada", ghost: 1 });
    expect(result.ok && result.data).toEqual({ answers: { name: "Ada" }, errors: {} });
  });

  test("leaves out characters the database refuses", () => {
    const result = validateAnswers(form, { name: "A\u0000da\ud800", notes: "\u0000" });
    expect(result.ok && result.data).toEqual({ answers: { name: "Ada" }, errors: {} });
    const onlyNul = validateAnswers(form, { name: "\u0000" });
    expect(onlyNul.ok && onlyNul.data.errors).toEqual({ name: "required" });
    // A complete pair is one character, not a broken one.
    expect(storableText("ok 😀")).toBe("ok 😀");
  });

  test("refuses non-object submissions", () => {
    expect(validateAnswers(form, ["Ada"]).ok).toBe(false);
    expect(validateAnswers(form, null).ok).toBe(false);
  });
});

describe("texts of a definition", () => {
  test("lose the characters the database refuses", () => {
    const [choice, scale] = definition(
      { ...question("pick", "single_choice", { options: [{ id: "a", label: "Al\u0000pha" }] }), title: "Pi\u0000ck", description: "\udc00Why" },
      question("scale", "linear_scale", { min: 1, max: 5, minLabel: "ba\u0000d", maxLabel: "good\ud800" }),
    ).questions;
    expect(choice).toMatchObject({ title: "Pick", description: "Why", config: { options: [{ label: "Alpha" }] } });
    expect(scale!.config).toMatchObject({ minLabel: "bad", maxLabel: "good" });
    const nulTitle = { schemaVersion: 1, kind: "survey", questions: [{ ...question("q", "date", {}), title: "\u0000" }] };
    expect(FormDefinitionSchema.safeParse(nulTitle).success).toBe(false);
  });
});

describe("publishIssues", () => {
  test("a choice cannot ask for more options than it has, but stays readable", () => {
    const impossible = definition(question("many", "multiple_choice", { options, minSelected: 4 }));
    expect(publishIssues(impossible, null)).toEqual(["min_exceeds_options"]);
    expect(upcastDefinition(impossible)).toEqual(impossible);
    expect(publishIssues(definition(question("many", "multiple_choice", { options, minSelected: 3 })), null)).toEqual([]);
  });

  test("a form needs a question", () => {
    expect(publishIssues(definition(), null)).toEqual(["no_questions"]);
  });

  test("a published question keeps its type", () => {
    const before = definition(question("q", "single_choice", { options }));
    const changed = definition(question("q", "dropdown", { options }));
    expect(publishIssues(changed, before)).toEqual(["type_changed"]);
    expect(publishIssues(before, before)).toEqual([]);
    // Removing or adding questions keeps the answers comparable.
    expect(publishIssues(definition(question("other", "short_text", { maxLength: 10 })), before)).toEqual([]);
  });
});

describe("evaluation", () => {
  test("summarizes every question and the days responses arrived", () => {
    const evaluation = createEvaluation(form, "UTC");
    const submissions: [Record<string, unknown>, string][] = [
      [{ name: "A", pick: "a", many: ["a", "b"], scale: 1, stars: 5, count: 10, day: "2026-01-15", notes: "first" }, "2026-12-01T08:00:00.000Z"],
      [{ name: "B", pick: "a", many: ["b"], scale: 5, stars: 4, count: 20, day: "2026-03-01" }, "2026-12-01T09:00:00.000Z"],
      [{ name: "C", pick: "c", scale: 3, count: 30 }, "2026-12-03T10:00:00.000Z"],
    ];
    for (const [answers, at] of submissions) evaluation.add(answers, at);
    const summary = evaluation.finish();

    expect(summary.responses).toBe(3);
    expect(summary.timeline).toEqual([
      { day: "2026-12-01", count: 2 },
      { day: "2026-12-03", count: 1 },
    ]);

    const pick = summary.questions.pick;
    expect(pick?.kind).toBe("choice");
    if (pick?.kind === "choice") {
      expect(pick.answered).toBe(3);
      expect(pick.counts.map((entry) => [entry.optionId, entry.count])).toEqual([
        ["a", 2],
        ["b", 0],
        ["c", 1],
      ]);
    }

    const many = summary.questions.many;
    if (many?.kind !== "choice") throw new Error("expected a choice summary");
    expect(many.multiple).toBe(true);
    expect(many.answered).toBe(2);
    expect(many.counts.find((entry) => entry.optionId === "b")?.count).toBe(2);

    const scale = summary.questions.scale;
    if (scale?.kind !== "scale") throw new Error("expected a scale summary");
    expect(scale.counts).toEqual([1, 0, 1, 0, 1]);
    expect(scale.mean).toBe(3);
    expect(scale.median).toBe(3);

    const count = summary.questions.count;
    if (count?.kind !== "number") throw new Error("expected a number summary");
    expect(count.answered).toBe(3);
    expect(count.mean).toBe(20);
    expect(count.min).toBe(10);
    expect(count.max).toBe(30);

    const notes = summary.questions.notes;
    if (notes?.kind !== "text") throw new Error("expected a text summary");
    expect(notes.answered).toBe(1);
    expect(notes.latest).toEqual(["first"]);

    const day = summary.questions.day;
    if (day?.kind !== "date") throw new Error("expected a date summary");
    expect(day.first).toBe("2026-01-15");
    expect(day.last).toBe("2026-03-01");
  });

  test("the timeline counts days in the given time zone and names it", () => {
    const evaluation = createEvaluation(form, "Europe/Berlin");
    evaluation.add({}, "2026-07-04T22:30:00.000Z");
    evaluation.add({}, "2026-07-04T21:30:00.000Z");
    const summary = evaluation.finish();
    expect(summary.timeline).toEqual([
      { day: "2026-07-04", count: 1 },
      { day: "2026-07-05", count: 1 },
    ]);
    expect(summary.timeZone).toBe("Europe/Berlin");
  });

  test("a summary stored before the time zone was recorded counts UTC days", () => {
    expect(FormSummarySchema.parse({ responses: 0, questions: {}, timeline: [] }).timeZone).toBe("UTC");
  });

  test("an empty form evaluates to zero responses", () => {
    const summary = createEvaluation(form, "UTC").finish();
    expect(summary.responses).toBe(0);
    expect(summary.timeline).toEqual([]);
  });

  test("number bins cover every value once", () => {
    const values = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const bins = binNumbers(values);
    expect(bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(values.length);
    expect(binNumbers([]).length).toBe(0);
    expect(binNumbers([4, 4, 4]).reduce((sum, bin) => sum + bin.count, 0)).toBe(3);
  });
});
