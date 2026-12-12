import { describe, expect, test } from "bun:test";
import { parseTodoHref, todoHrefWith } from "../src/view-state";

describe("todo URL state", () => {
  test("normalizes SSR and browser list state through one contract", () => {
    expect(parseTodoHref("/app/todos?status=bogus&view=nope&limit=999")).toEqual({
      href: "/app/todos",
      query: { status: "open", limit: 100 },
      status: "open",
      view: "cards",
      selectedId: null,
    });
    expect(parseTodoHref("/app/todos?status=completed&query=%20ship%20&limit=20&view=table")).toMatchObject({
      href: "/app/todos?status=completed&query=ship&limit=20&view=table",
      query: { status: "completed", query: "ship", limit: 20 },
      view: "table",
    });
  });

  test("builds reloadable selection and view links", () => {
    const id = "4f752f48-332f-4c72-89de-e843e0459afb";
    expect(todoHrefWith("/app/todos?status=all", { selectedId: id, view: "table" })).toBe(
      `/app/todos/${id}?status=all&view=table`,
    );
    expect(todoHrefWith(`/app/todos/${id}?status=all&view=table`, { selectedId: null })).toBe(
      "/app/todos?status=all&view=table",
    );
  });
});
