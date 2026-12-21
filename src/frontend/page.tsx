import { auth, getLocale, getDateConfig, type AuthContext } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { TodoIdSchema } from "../contracts";
import { ssr } from "../config";
import { captureTodoLiveCursor, createTodoContext, todoAccessService, todosService } from "../service";
import { parseTodoHref } from "../view-state";
import TodosWorkspace from "./TodosWorkspace.island";
import { messages } from "../i18n";

export default ssr<AuthContext>(async (c) => {
  const { t } = messages.resolve([getLocale(c)]);
  // The page repeats the check: one context from its own verified authority.
  const ctx = createTodoContext(auth.getAuthority(c), c.req.raw.signal);
  const requestUrl = new URL(c.req.raw.url);
  const route = parseTodoHref(`${requestUrl.pathname}${requestUrl.search}`);
  const id = route.selectedId ? TodoIdSchema.safeParse(route.selectedId) : null;
  if (id && !id.success) return ssr.error(c, 404);
  // Capture the cursor before the snapshot so replay covers events racing these reads.
  const initialLiveCursor = await captureTodoLiveCursor();
  const [listResult, selectedResult] = await Promise.all([
    todosService.list({ ...route.query, ctx }),
    id?.success ? todosService.read({ id: id.data, ctx }) : Promise.resolve(null),
  ]);
  if (!listResult.ok) return ssr.error(c, listResult.error.status);
  if (selectedResult && !selectedResult.ok) return ssr.error(c, selectedResult.error.status);
  const selected = selectedResult?.data ?? null;
  const accessResult = selected
    ? await todoAccessService.list({ todoId: selected.id, ctx })
    : null;
  if (accessResult && !accessResult.ok) return ssr.error(c, accessResult.error.status);

  return () => (
    <Layout c={c} fullWidth title={[{ title: t.start, href: "/" }, { title: t.todos }]}>
      <TodosWorkspace
        items={listResult.data.items}
        total={listResult.data.total}
        selected={selected}
        selectedAccess={accessResult?.data ?? []}
        requestHref={route.href}
        initialLiveCursor={initialLiveCursor}
        timeZone={getDateConfig(c).timeZone ?? "UTC"}
      />
    </Layout>
  );
});
