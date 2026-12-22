import { strict as assert } from "node:assert";
import { dirname } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { LocaleProvider } from "@k2b/ui";
import type { FormDetail, PublicForm, Results, VisibleForm } from "../src/contracts";
import { plugin } from "../src/config";

// .tsx modules need the Solid transform; static imports would load before it is registered.
Bun.plugin(plugin());
const { default: FormsWorkspace } = await import("../src/frontend/FormsWorkspace.island");
const { default: FormFill } = await import("../src/frontend/FormFill.island");
const { default: FormResults } = await import("../src/frontend/FormResults.island");
const { default: FormShare } = await import("../src/frontend/FormShare.island");
const { canExportRespondents, exportHref } = await import("../src/frontend/export-dialog");

const cloudDirectory = dirname(Bun.resolveSync("@k2b/cloud", import.meta.dir));
for (const name of ["solid-js", "@k2b/ui", "@k2b/ssr"]) {
  assert.equal(Bun.resolveSync(name, cloudDirectory), Bun.resolveSync(name, import.meta.dir), `${name} must have one consumer instance`);
}

const render = (locale: string, component: (props: never) => unknown, props: unknown) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(component as never, props as never);
      },
    }),
  );

const definition = {
  schemaVersion: 1 as const,
  kind: "survey" as const,
  questions: [
    { id: "name", type: "short_text" as const, title: "Your name", description: "", required: true, config: { maxLength: 50 } },
    {
      id: "pick",
      type: "single_choice" as const,
      title: "Favourite colour",
      description: "",
      required: false,
      config: {
        options: [
          { id: "r", label: "Red" },
          { id: "g", label: "Green" },
        ],
      },
    },
  ],
};

const form: VisibleForm = {
  id: "4f752f48-332f-4c72-89de-e843e0459afb",
  kind: "survey",
  title: "SSR survey",
  description: "",
  status: "open",
  responseMode: "anonymous",
  dueAt: "2027-01-01T12:00:00.000Z",
  closedAt: null,
  publishedVersion: 1,
  responseCount: 4,
  createdBy: "11111111-1111-4111-8111-111111111111",
  createdAt: "2026-12-01T08:00:00.000Z",
  updatedAt: "2026-12-01T08:00:00.000Z",
  permission: "admin",
};
const detail: FormDetail = { ...form, draft: definition, unpublishedChanges: false, publishedTypes: { name: "short_text", pick: "single_choice" } };

// The list, in both languages, with its filters as links.
const listProps = { items: [form], total: 1, view: "all", openCreate: false, timeZone: "Europe/Berlin" };
const en = render("en", FormsWorkspace, listProps);
const de = render("de", FormsWorkspace, listProps);
assert.match(en, /SSR survey/);
assert.match(en, /New form/);
assert.match(de, /Neue Umfrage/);
assert.doesNotMatch(render("en", FormsWorkspace, listProps), /Neue Umfrage/);
assert.match(en, /href="\/app\/forms\?status=closed"/);
assert.match(en, /href="\/app\/forms\/4f752f48-332f-4c72-89de-e843e0459afb"/);

// The page behind a share link: every question, the anonymity promise, no collaborator navigation.
const publicForm: PublicForm = {
  title: "SSR survey",
  description: "Tell us",
  responseMode: "anonymous",
  dueAt: form.dueAt,
  accepting: true,
  definition,
  signedIn: false,
  own: null,
};
const fill = render("en", FormFill, { token: "A".repeat(43), form: publicForm, loginUrl: "/auth/login", timeZone: "Europe/Berlin" });
assert.match(fill, /Your name/);
assert.match(fill, /Favourite colour/);
assert.match(fill, /Red/);
assert.match(fill, /anonymous/);
assert.doesNotMatch(fill, /\/app\/forms\?status=/);
const closed = render("de", FormFill, { token: "A".repeat(43), form: { ...publicForm, accepting: false }, loginUrl: "/auth/login", timeZone: "Europe/Berlin" });
assert.match(closed, /Diese Umfrage ist geschlossen/);
assert.doesNotMatch(closed, /Your name/);

// Results before the due date show only the count; after closing, every question's evaluation.
const waiting = render("en", FormResults, { form: detail, results: null, failed: false, timeZone: "Europe/Berlin" });
assert.match(waiting, /4 responses so far/);
const results: Results = {
  formId: form.id,
  version: 1,
  definition,
  computedAt: "2027-01-01T12:01:00.000Z",
  final: true,
  summary: {
    responses: 2,
    timeZone: "Europe/Berlin",
    timeline: [
      { day: "2026-12-02", count: 1 },
      { day: "2026-12-03", count: 1 },
    ],
    questions: {
      name: { kind: "text", answered: 2, latest: ["Ada", "Grace"] },
      pick: {
        kind: "choice",
        multiple: false,
        answered: 2,
        counts: [
          { optionId: "r", label: "Red", count: 1 },
          { optionId: "g", label: "Green", count: 1 },
        ],
      },
    },
  },
};
const done = render("en", FormResults, {
  form: { ...detail, status: "closed", closedAt: "2027-01-01T12:00:00.000Z" },
  results,
  failed: false,
  timeZone: "Europe/Berlin",
});
assert.match(done, /Favourite colour/);
assert.match(done, /Grace/);
assert.match(done, /Days in time zone Europe\/Berlin/);

// The words at the ends of a linear scale reach respondents and readers of the results; a rating has none.
const scaled = {
  ...definition,
  questions: [
    { id: "scale", type: "linear_scale" as const, title: "Mood", description: "", required: false, config: { min: 1, max: 5, minLabel: "very poor", maxLabel: "very good" } },
    { id: "stars", type: "rating" as const, title: "Stars", description: "", required: false, config: { max: 5 } },
  ],
};
const scaleFill = render("en", FormFill, { token: "A".repeat(43), form: { ...publicForm, definition: scaled }, loginUrl: "/auth/login", timeZone: "Europe/Berlin" });
assert.match(scaleFill, /1 – very poor/);
assert.match(scaleFill, /5 – very good/);
const steps = { kind: "scale" as const, answered: 1, min: 1, max: 5, counts: [0, 0, 0, 0, 1], mean: 5, median: 5 };
const scaleDone = render("en", FormResults, {
  form: { ...detail, status: "closed", closedAt: "2027-01-01T12:00:00.000Z" },
  results: { ...results, definition: scaled, summary: { ...results.summary, questions: { scale: steps, stars: steps } } },
  failed: false,
  timeZone: "Europe/Berlin",
});
assert.equal(scaleDone.match(/1 – very poor · 5 – very good/g)?.length, 1);
// The JSON is behind the export dialog: the page offers the way there, not the file.
assert.match(done, /Export…/);
assert.doesNotMatch(done, /\/export\?/);
const doneReader = render("en", FormResults, {
  form: { ...detail, permission: "read", status: "closed", closedAt: "2027-01-01T12:00:00.000Z" },
  results,
  failed: false,
  timeZone: "Europe/Berlin",
});
assert.doesNotMatch(doneReader, /Export…/);
assert.equal(exportHref("f1", { responses: true, respondents: false }), "/api/forms/f1/export?responses=true&respondents=false");
assert.equal(exportHref("f1", { responses: false, respondents: true }), "/api/forms/f1/export?responses=false&respondents=false");
assert.equal(canExportRespondents({ responseMode: "tracked", permission: "write" }), false);
assert.equal(canExportRespondents({ responseMode: "anonymous", permission: "admin" }), false);
assert.equal(canExportRespondents({ responseMode: "tracked", permission: "admin" }), true);
const failed = render("en", FormResults, { form: { ...detail, status: "closed" }, results: null, failed: true, timeZone: "Europe/Berlin" });
assert.match(failed, /The results could not be loaded/);

// Sharing: the full link for editors, none for readers.
const link = { token: "A".repeat(43), path: `/share/forms/${"A".repeat(43)}`, createdAt: "2026-12-01T08:00:00.000Z" };
const share = render("en", FormShare, { form: detail, link, access: [], origin: "https://cloud.example", timeZone: "Europe/Berlin" });
assert.ok(share.includes(`https://cloud.example/share/forms/${"A".repeat(43)}`));
assert.match(share, /Delete form/);
const reader = render("en", FormShare, { form: { ...detail, permission: "read" }, link: null, access: [], origin: "https://cloud.example", timeZone: "Europe/Berlin" });
assert.doesNotMatch(reader, /\/share\/forms\//);
assert.doesNotMatch(reader, /Delete form/);

console.log("SSR locales, share links, fill page and results passed.");
