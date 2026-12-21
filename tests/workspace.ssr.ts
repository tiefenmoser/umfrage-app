import { strict as assert } from "node:assert";
import { dirname } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { LocaleProvider } from "@k2b/ui";
import type { VisibleTodo } from "../src/contracts";
import { dates } from "@k2b/stdlib";
import { plugin } from "../src/config";

// .tsx modules need the Solid transform; static imports would load before it is registered.
Bun.plugin(plugin());
const { default: Workspace } = await import("../src/frontend/TodosWorkspace.island");

const cloudDirectory = dirname(Bun.resolveSync("@k2b/cloud", import.meta.dir));
for (const name of ["solid-js", "@k2b/ui", "@k2b/ssr"]) {
  assert.equal(Bun.resolveSync(name, cloudDirectory), Bun.resolveSync(name, import.meta.dir), `${name} must have one consumer instance`);
}
const todo: VisibleTodo = {
  id: "4f752f48-332f-4c72-89de-e843e0459afb", title: "SSR fixture", completed: false,
  createdBy: "11111111-1111-4111-8111-111111111111", permission: "admin",
  createdAt: "2026-09-08T16:00:00.000Z", updatedAt: "2026-09-08T17:00:00.000Z",
};
const render = (locale: string, detail = false, view = "table", permission: VisibleTodo["permission"] = "admin") => renderToString(() => createComponent(LocaleProvider, {
  locale,
  get children() {
    return createComponent(Workspace, {
      items: detail ? [{ ...todo, permission }] : [], total: detail ? 1 : 0, selected: detail ? { ...todo, permission } : null, selectedAccess: [],
      requestHref: detail ? `/app/todos/${todo.id}?view=${view}` : "/app/todos", initialLiveCursor: null, timeZone: "Europe/Berlin",
    });
  },
}));
const [en, de, enAgain] = await Promise.all(["en", "de", "en"].map(async (locale) => render(locale)));
assert.ok(en && de && enAgain);
assert.match(en, /New todo/);
assert.match(de, /Neue Aufgabe/);
assert.match(enAgain, /New todo/);
assert.doesNotMatch(enAgain, /Neue Aufgabe/);
assert.match(de, /href="\/app\/todos\?status=completed"/);
const detail = render("de", true);
assert.match(detail, /SSR fixture/);
assert.match(detail, /Zusammenarbeit/);
assert.match(detail, /Zeitpunkte/);
assert.match(detail, /k2b-data-table/);
assert.ok(detail.includes(dates.formatDateTime(todo.updatedAt, { locale: "de", timeZone: "Europe/Berlin" })));
assert.match(detail, /Aufgabe bearbeiten/);
assert.doesNotMatch(render("de", true, "table", "read"), /Aufgabe bearbeiten/);
const cards = render("en", true, "cards");
const card = cards.match(/<article\b[^>]*todo-card\b[\s\S]*?<\/article>/)?.[0];
assert.ok(card);
assert.equal((card.match(/<a\b/g) ?? []).length, 1);
assert.match(card, /todo-card-link/);
assert.match(card, new RegExp(`href="/app/todos/${todo.id}`));
assert.doesNotMatch(card.match(/<a\b[\s\S]*?<\/a>/)?.[0] ?? "", /<input\b|<button\b/);
console.log("SSR locales, reloadable links and shared dependency identity passed.");
