import { TodoListQuerySchema, TodoViewSchema, type TodoListQuery } from "./contracts";

export type TodoStatus = TodoListQuery["status"];
export type TodoView = "cards" | "table";

export type TodoHrefState = {
  href: string;
  query: TodoListQuery;
  status: TodoStatus;
  view: TodoView;
  selectedId: string | null;
};

export const parseTodoHref = (href: string): TodoHrefState => {
  const url = new URL(href, "http://todos.local");
  const parsedQuery = TodoListQuerySchema.safeParse({
    status: url.searchParams.get("status") ?? undefined,
    query: url.searchParams.get("query") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
  });
  const query = parsedQuery.success ? parsedQuery.data : TodoListQuerySchema.parse({});
  const view = TodoViewSchema.catch("cards").parse(url.searchParams.get("view") ?? undefined);
  const selectedMatch = /^\/app\/todos\/([^/]+)$/.exec(url.pathname);
  const selectedId = selectedMatch?.[1] ? decodeURIComponent(selectedMatch[1]) : null;
  const params = new URLSearchParams();

  if (query.status !== "open") params.set("status", query.status);
  if (query.query) params.set("query", query.query);
  if (query.limit !== 100) params.set("limit", String(query.limit));
  if (view !== "cards") params.set("view", view);

  const search = params.toString();
  return {
    href: `${url.pathname}${search ? `?${search}` : ""}`,
    query,
    status: query.status,
    view,
    selectedId,
  };
};

export const todoHrefWith = (
  source: string,
  patch: { status?: TodoStatus; view?: TodoView; selectedId?: string | null },
): string => {
  const current = parseTodoHref(source);
  const url = new URL(current.href, "http://todos.local");
  const status = patch.status ?? current.status;
  const view = patch.view ?? current.view;

  if (status === "open") url.searchParams.delete("status");
  else url.searchParams.set("status", status);
  if (view === "cards") url.searchParams.delete("view");
  else url.searchParams.set("view", view);
  if (patch.selectedId !== undefined) {
    url.pathname = patch.selectedId ? `/app/todos/${encodeURIComponent(patch.selectedId)}` : "/app/todos";
  }

  return parseTodoHref(`${url.pathname}${url.search}`).href;
};
