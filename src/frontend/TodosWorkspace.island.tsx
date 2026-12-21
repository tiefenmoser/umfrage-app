import {
  documentNavigate,
  Link,
  listenPopState,
  navigate,
  type LinkNavigateEvent,
} from "@k2b/ssr/nav";
import { dates } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import {
  AppWorkspace,
  Button,
  Checkbox,
  DataTable,
  type DataTableColumn,
  DescriptionList,
  DetailPanel,
  createNavigation,
  IconButtonLink,
  openSpotlightSearch,
  NoticeCard,
  Placeholder,
  prompts,
  ScrollArea,
  Section,
  SegmentedControl,
  SpotlightButton,
  StatusBadge,
  TextInput,
  toast,
  useLocale,
  Format,
} from "@k2b/ui";
import { live } from "@k2b/cloud/browser/live";
import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { WorkspaceNavigationProvider } from "@k2b/cloud/ssr/islands";
import { PermissionEditor } from "@k2b/cloud/access/ui";
import type { AccessEntry, Principal } from "@k2b/cloud/contracts";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { TodoListResponse, VisibleTodo } from "../contracts";
import { apiClient } from "../api/client";
import { TODOS_LIVE_CHANNEL, TODOS_LIVE_URL, TodoLiveEventSchema } from "../live-events";
import { parseTodoHref, todoHrefWith, type TodoView } from "../view-state";
import { messages, type Messages } from "../i18n";

type Props = {
  items: VisibleTodo[];
  total: number;
  selected: VisibleTodo | null;
  selectedAccess: AccessEntry[];
  requestHref: string;
  initialLiveCursor: string | null;
  timeZone: string;
};

type WorkspaceSnapshot = {
  source: string;
  items: VisibleTodo[];
  total: number;
  selected: VisibleTodo | null;
  selectedAccess: AccessEntry[];
  detailError: string | null;
};

const errorMessage = async (response: { json: () => Promise<unknown> }, fallback: string): Promise<string> => {
  const body = (await response.json().catch(() => null)) as { message?: string } | null;
  return body?.message ?? fallback;
};

const statusTone = (todo: VisibleTodo): "ok" | "neutral" => (todo.completed ? "ok" : "neutral");

const EditTodoDialog = (props: { todo: VisibleTodo; close: () => void; afterSaved: () => Promise<void> }) => {
  const locale = useLocale();
  const t = () => messages.resolve([locale()]).t;
  const [title, setTitle] = createSignal(props.todo.title);
  const save = mutation.create<void, string>({
    mutation: async (title, { abortSignal }) => {
      const response = await apiClient[":id"].$patch({
        param: { id: props.todo.id },
        json: { title, expectedUpdatedAt: props.todo.updatedAt },
      }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await errorMessage(response, t().updateFailed));
    },
    onSuccess: () => {
      props.close();
      toast.success(t().savedToast);
      void props.afterSaved().catch(() => undefined);
    },
  });
  onCleanup(() => save.abort());
  return (
    <form class="flex flex-col gap-4" onSubmit={(event) => {
      event.preventDefault();
      const value = title().trim();
      if (value && value.length <= 160 && !save.loading()) void save.mutate(value);
    }}>
      <TextInput label={t().title} value={title()} onValueChange={setTitle} required maxLength={160} disabled={save.loading()} />
      <Show when={save.error()}>
        {(error) => <NoticeCard tone="danger" title={t().updateFailed} detail={error().message} />}
      </Show>
      <div class="flex justify-end gap-2">
        <Button variant="secondary" type="button" onClick={props.close} disabled={save.loading()}>{t().cancel}</Button>
        <Button type="submit" loading={save.loading()} disabled={!title().trim() || title().trim().length > 160}>{t().save}</Button>
      </div>
    </form>
  );
};

const TodoCompletionToggle = (props: {
  todo: VisibleTodo;
  afterSaved: () => Promise<void>;
}) => {
  const locale = useLocale();
  const t = () => messages.resolve([locale()]).t;
  const update = mutation.create<boolean, boolean>({
    mutation: async (completed, { abortSignal }) => {
      const response = await apiClient[":id"].completed.$patch(
        {
          param: { id: props.todo.id },
          json: { completed, expectedUpdatedAt: props.todo.updatedAt },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await errorMessage(response, t().updateFailed));
      await props.afterSaved();
      return completed;
    },
    onSuccess: (completed) => toast.success(completed ? t().completedToast : t().reopenedToast),
    onError: (error) => prompts.error(error.message),
  });

  return (
    <Checkbox
      aria-label={props.todo.completed ? t().reopenNamed({ title: props.todo.title }) : t().completeNamed({ title: props.todo.title })}
      value={props.todo.completed}
      disabled={props.todo.permission === "read" || update.loading()}
      onValueChange={(completed) => void update.mutate(completed)}
    />
  );
};

const loadWorkspace = async (source: string, signal: AbortSignal, t: Messages): Promise<WorkspaceSnapshot> => {
  const route = parseTodoHref(source);
  const listResponse = await apiClient.index.$get(
    {
      query: {
        status: route.query.status,
        ...(route.query.query ? { query: route.query.query } : {}),
        limit: String(route.query.limit),
      },
    },
    { init: { signal } },
  );
  if (!listResponse.ok) throw new Error(await errorMessage(listResponse, t.loadFailed));
  const { items, total } = (await listResponse.json()) as TodoListResponse;
  if (!route.selectedId) return { source: route.href, items, total, selected: null, selectedAccess: [], detailError: null };

  const selectedResponse = await apiClient[":id"].$get(
    { param: { id: route.selectedId } },
    { init: { signal } },
  );
  if (selectedResponse.status === 403 || selectedResponse.status === 404) {
    return {
      source: route.href,
      items,
      total,
      selected: null,
      selectedAccess: [],
      detailError: selectedResponse.status === 403 ? t.denied : t.missing,
    };
  }
  if (!selectedResponse.ok) throw new Error(await errorMessage(selectedResponse, t.readFailed));
  const selected = (await selectedResponse.json()) as VisibleTodo;
  const accessResponse = await apiClient[":id"].access.$get(
    { param: { id: route.selectedId } },
    { init: { signal } },
  );
  if (!accessResponse.ok) throw new Error(await errorMessage(accessResponse, t.accessFailed));
  const selectedAccess = (await accessResponse.json()) as AccessEntry[];
  return { source: route.href, items, total, selected, selectedAccess, detailError: null };
};

export default function TodosWorkspace(props: Props) {
  const locale = useLocale();
  const t = () => messages.resolve([locale()]).t;
  const formatDate = (value: string) => dates.formatDateTime(value, { locale: locale(), timeZone: props.timeZone });
  const statusLabel = (todo: VisibleTodo) => todo.completed ? t().completed : t().open;
  const [requestedSource, setRequestedSource] = createSignal(props.requestHref);
  const [source, setSource] = createSignal(props.requestHref);
  const state = createMemo(() => parseTodoHref(source()));
  const selectedId = () => state().selectedId;
  const initialSnapshot: WorkspaceSnapshot = {
      source: props.requestHref,
      items: props.items,
      total: props.total,
      selected: props.selected,
      selectedAccess: props.selectedAccess,
      detailError: null,
  };
  const workspace = query.create<string, WorkspaceSnapshot, { type: "local" | "live" }>({
    source: requestedSource,
    initial: { source: props.requestHref, data: initialSnapshot },
    load: (target, { abortSignal }) => loadWorkspace(target, abortSignal, t()),
  });
  // Every todo the viewer can read; each event or resync reloads the authorized snapshot,
  // and the cursor moves only after that read resolved.
  const updates = live.create({
    url: TODOS_LIVE_URL,
    channel: TODOS_LIVE_CHANNEL,
    scope: () => ({}),
    cursor: props.initialLiveCursor,
    parse: (data) => TodoLiveEventSchema.parse(data),
    refresh: [{ invalidate: () => workspace.invalidate({ type: "live" }) }],
  });
  const liveStopped = () => updates.status() === "failed" || updates.status() === "revoked";
  let navigationSequence = 0;

  const loadAndApply = async (target: string): Promise<boolean> => {
    const sequence = ++navigationSequence;
    setRequestedSource(target);
    await workspace.refresh();
    if (sequence !== navigationSequence) return false;
    const loaded = workspace.data();
    if (!loaded || loaded.source !== target) {
      setRequestedSource(source());
      throw workspace.error() ?? new Error(t().navigationFailed);
    }
    setSource(target);
    return true;
  };

  const refresh = async (): Promise<void> => {
    await workspace.invalidate({ type: "local" });
  };

  const reconcileAfterWrite = async (): Promise<void> => {
    try {
      await refresh();
    } catch {
      await prompts.error(t().savedRefreshFailed);
      throw new Error(t().reconcileFailed);
    }
  };

  const navigateHref = async (href: string): Promise<void> => {
    try {
      if (await loadAndApply(href)) navigate(href, { scroll: "preserve" });
    } catch {
      documentNavigate(href);
    }
  };

  const handleNavigate = async (event: LinkNavigateEvent): Promise<void> => {
    if (await loadAndApply(event.href)) event.push(event.href, { scroll: "preserve" });
  };

  const current = () => {
    const loaded = workspace.data();
    return loaded?.source === source() ? loaded : undefined;
  };

  const createTodo = mutation.create<string, string>({
    mutation: async (title, { abortSignal }) => {
      const response = await apiClient.index.$post({ json: { title } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await errorMessage(response, t().createFailed));
      return (await response.json()).id;
    },
    onSuccess: (id) => {
      toast.success(t().createdToast);
      void navigateHref(todoHrefWith(source(), { selectedId: id }));
    },
    onError: (error) => prompts.error(error.message),
  });

  const create = async () => {
    const values = await prompts.form({
      title: t().newTodo,
      icon: "ti ti-plus",
      fields: { title: { type: "text", label: t().title, required: true, maxLength: 160, placeholder: t().titlePlaceholder } },
      confirmText: t().create,
    });
    const title = String(values?.title ?? "").trim();
    if (title) createTodo.mutate(title);
  };

  const openSearch = async () => {
    const selected = await openSpotlightSearch<VisibleTodo>({
      title: t().search,
      icon: "ti ti-checklist",
      placeholder: t().searchPlaceholder,
      minQueryLength: 1,
      noResultsText: t().searchEmpty,
      resolve: async ({ query: search, abortSignal }) => {
        const response = await apiClient.index.$get(
          { query: { status: "all", query: search.trim(), limit: "20" } },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) throw new Error(await errorMessage(response, t().searchFailed));
        const payload = (await response.json()) as TodoListResponse;
        return payload.items.map((todo) => ({
          value: todo,
          label: todo.title,
          desc: `${statusLabel(todo)} · ${t().updated} ${formatDate(todo.updatedAt)}`,
          icon: todo.completed ? "ti ti-circle-check" : "ti ti-circle",
        }));
      },
    });
    if (selected?.value) void navigateHref(todoHrefWith(source(), { selectedId: selected.value.id }));
  };

  onMount(() => {
    const stopSearchCommand = registerContextAwareCommand({
      id: "todos.search",
      title: t().search,
      description: t().searchCommandDescription,
      icon: "ti ti-search",
      shortcut: "mod+shift+k",
      keywords: ["todos", "tasks", "search"],
      action: openSearch,
    });
    const stopPopState = listenPopState(({ url }) => {
      const href = `${url.pathname}${url.search}`;
      void loadAndApply(href).catch(() => documentNavigate(href, { replace: true }));
    });
    onCleanup(() => {
      stopSearchCommand();
      stopPopState();
    });
  });

  const columns = createMemo<DataTableColumn<VisibleTodo>[]>(() => [
    { id: "complete", header: <span class="sr-only">{t().completion}</span>, class: "w-12" },
    { id: "title", header: t().todo, value: "title" },
    { id: "status", header: t().status, class: "w-32" },
    { id: "updated", header: t().updated, value: "updatedAt", class: "w-52" },
    { id: "permission", header: t().access, value: "permission", class: "w-28" },
    { id: "open", header: <span class="sr-only">{t().openDetails}</span>, class: "w-12" },
  ]);

  const todoCheckbox = (todo: VisibleTodo) => <TodoCompletionToggle todo={todo} afterSaved={reconcileAfterWrite} />;

  const cards = () => (
    <ScrollArea class="min-h-0 flex-1 px-3 pb-3 sm:px-4" scrollPreserveKey="todos-card-view">
      <div class="grid grid-cols-1 gap-2 md:grid-cols-2 2xl:grid-cols-3">
        <For each={current()?.items ?? []}>
          {(todo) => (
            <article class="todo-card group relative isolate flex min-w-0 items-start gap-3 rounded-xl p-4 transition-colors">
              <div class="relative z-10 shrink-0">{todoCheckbox(todo)}</div>
              <div class="min-w-0 flex-1">
                <Link
                  class="todo-card-link block font-medium text-primary transition-colors group-hover:app-accent-text"
                  href={todoHrefWith(source(), { selectedId: todo.id })}
                  onNavigate={handleNavigate}
                  scroll="preserve"
                >
                  <span class={`block truncate ${todo.completed ? "line-through opacity-70" : ""}`}>{todo.title}</span>
                </Link>
                <p class="mt-1 truncate text-xs text-dimmed">{t().updated} <Format.DateTime value={todo.updatedAt} timeZone={props.timeZone} /></p>
              </div>
              <StatusBadge tone={statusTone(todo)} label={statusLabel(todo)} />
            </article>
          )}
        </For>
      </div>
    </ScrollArea>
  );

  const table = () => (
    <div class="min-h-0 flex-1 px-3 pb-3 sm:px-4">
      <DataTable
        rows={current()?.items ?? []}
        columns={columns()}
        getRowId={(todo) => todo.id}
        selectedRowId={current()?.selected?.id}
        ariaLabel={t().todos}
        class="h-full min-h-0"
        density="compact"
        surface="paper"
        hoverRows
        renderCell={({ row, col, value, render }) => {
          const href = todoHrefWith(source(), { selectedId: row.id });
          if (col.id === "complete") return todoCheckbox(row);
          if (col.id === "title") {
            return (
              <Link
                href={href}
                scroll="preserve"
                onNavigate={handleNavigate}
                class={`block truncate font-medium text-primary hover:app-accent-text ${row.completed ? "line-through opacity-70" : ""}`}
              >
                {row.title}
              </Link>
            );
          }
          if (col.id === "status") return <StatusBadge tone={statusTone(row)} label={statusLabel(row)} />;
          if (col.id === "updated") return <span class="text-dimmed"><Format.DateTime value={row.updatedAt} timeZone={props.timeZone} /></span>;
          if (col.id === "permission") return <span class="capitalize text-secondary">{t()[row.permission]}</span>;
          if (col.id === "open") {
            return (
              <IconButtonLink
                href={href}
                navigation="enhanced"
                scroll="preserve"
                onNavigate={handleNavigate}
                size="sm"
                label={t().openNamed({ title: row.title })}
              >
                <i class="ti ti-chevron-right" aria-hidden="true" />
              </IconButtonLink>
            );
          }
          return render(value);
        }}
      />
    </div>
  );

  const navItems = () => (
    <AppWorkspace.SidebarSection title={t().views}>
      <AppWorkspace.SidebarItem icon="ti ti-circle" active={state().status === "open"} href={todoHrefWith(source(), { status: "open", selectedId: null })} navigation="enhanced" scroll="preserve" onNavigate={handleNavigate}>
        {t().open}
      </AppWorkspace.SidebarItem>
      <AppWorkspace.SidebarItem icon="ti ti-circle-check" active={state().status === "completed"} href={todoHrefWith(source(), { status: "completed", selectedId: null })} navigation="enhanced" scroll="preserve" onNavigate={handleNavigate}>
        {t().completed}
      </AppWorkspace.SidebarItem>
      <AppWorkspace.SidebarItem icon="ti ti-list" active={state().status === "all"} href={todoHrefWith(source(), { status: "all", selectedId: null })} navigation="enhanced" scroll="preserve" onNavigate={handleNavigate}>
        {t().all}
      </AppWorkspace.SidebarItem>
    </AppWorkspace.SidebarSection>
  );

  const statusHref = (status: "open" | "completed" | "all") => todoHrefWith(source(), { status, selectedId: null });
  const navigation = createNavigation({
    items: () => [
      {
        id: "views",
        label: t().views,
        section: true,
        children: [
          { id: "open", label: t().open, icon: "ti ti-circle", active: state().status === "open", href: statusHref("open"), navigation: "enhanced", scroll: "preserve" },
          { id: "completed", label: t().completed, icon: "ti ti-circle-check", active: state().status === "completed", href: statusHref("completed"), navigation: "enhanced", scroll: "preserve" },
          { id: "all", label: t().all, icon: "ti ti-list", active: state().status === "all", href: statusHref("all"), navigation: "enhanced", scroll: "preserve" },
        ],
      },
      { id: "new", label: t().newTodo, icon: "ti ti-plus", action: "new", disabled: createTodo.loading() },
    ],
    onAction: (action) => {
      if (action === "new") void create();
    },
    onNavigate: handleNavigate,
  });

  const createButton = (className?: string) => (
    <Button size="sm" variant="secondary" class={className} loading={createTodo.loading()} onClick={() => void create()}>
      <i class="ti ti-plus" aria-hidden="true" /> {t().newTodo}
    </Button>
  );

  const selected = () => current()?.selected ?? null;
  const detailError = () => current()?.detailError ?? null;
  const liveLabel = () => {
    if (workspace.refreshing()) return t().updating;
    if (liveStopped()) return t().liveUnavailable;
    if (updates.status() === "live") return t().live;
    if (updates.status() === "catching-up") return t().updating;
    return t().connecting;
  };

  return (
    <AppWorkspace>
      <WorkspaceNavigationProvider label={t().todos} navigation={navigation} />
      <AppWorkspace.Sidebar collapsible>
        <AppWorkspace.SidebarDesktop>
          <div class="flex flex-col gap-2 px-2 pt-2" data-sidebar-mode="expanded">
            <SpotlightButton
              variant="sidebar"
              label={t().search}
              shortcut="mod+shift+k"
              onClick={openSearch}
            />
            {createButton("w-full justify-start")}
          </div>
          <AppWorkspace.SidebarIconGrid sidebarMode="collapsed">
            <AppWorkspace.SidebarIconAction icon="ti ti-search" label={t().search} onClick={() => void openSearch()} />
            <AppWorkspace.SidebarIconAction icon="ti ti-plus" label={t().newTodo} disabled={createTodo.loading()} onClick={() => void create()} />
          </AppWorkspace.SidebarIconGrid>
          <AppWorkspace.SidebarBody scrollPreserveKey="todos-sidebar">{navItems()}</AppWorkspace.SidebarBody>
        </AppWorkspace.SidebarDesktop>
      </AppWorkspace.Sidebar>

      <AppWorkspace.Content>
        <AppWorkspace.Main scroll={false}>
          <div class="flex min-h-0 flex-1 flex-col">
            <header class="flex shrink-0 flex-col items-stretch justify-between gap-3 px-3 py-3 sm:flex-row sm:items-center sm:px-4">
              <div class="min-w-0">
                <h1 class="truncate text-base font-semibold text-primary">
                  {state().status === "open" ? t().openTodos : state().status === "completed" ? t().completedTodos : t().allTodos}
                </h1>
                <p class="mt-0.5 truncate text-xs text-dimmed">
                  {t().count({ count: current()?.total ?? 0 })}
                  <span aria-live="polite"> · {liveLabel()}</span>
                </p>
              </div>
              <SegmentedControl<TodoView>
                value={state().view}
                ariaLabel={t().view}
                size="sm"
                class="todos-view-switcher"
                options={[
                  { value: "cards", label: t().cards, icon: "ti ti-layout-grid" },
                  { value: "table", label: t().table, icon: "ti ti-table" },
                ]}
                onValueChange={(view) => void navigateHref(todoHrefWith(source(), { view }))}
              />
            </header>

            <Show when={liveStopped()}>
              <div class="mx-3 mb-3 sm:mx-4">
                <NoticeCard tone="danger" title={t().liveFailed} detail={t().liveStoppedDetail}>
                  <Show when={updates.status() === "failed"}>
                    <Button size="xs" variant="secondary" onClick={() => updates.retry()}>{t().retry}</Button>
                  </Show>
                  <Button size="xs" variant="secondary" onClick={() => documentNavigate(source())}>{t().reload}</Button>
                </NoticeCard>
              </div>
            </Show>

            <Show when={workspace.error()}>
              {(error) => (
                <div class="mx-3 mb-3 sm:mx-4">
                  <NoticeCard tone="danger" title={t().refreshFailed} detail={error().message}>
                    <Button size="xs" variant="secondary" onClick={() => void refresh().catch(() => undefined)}>{t().retry}</Button>
                  </NoticeCard>
                </div>
              )}
            </Show>

            <Show
              when={(current()?.items.length ?? 0) > 0}
              fallback={
                <div class="flex min-h-0 flex-1 items-start justify-center px-4 pt-10">
                  <Placeholder
                    state="empty"
                    icon="ti ti-checklist"
                    title={t().empty}
                    description={state().status === "completed" ? t().completedEmpty : t().createEmpty}
                    action={<Button variant="secondary" size="sm" onClick={() => void create()}>{t().createTodo}</Button>}
                  />
                </div>
              }
            >
              {state().view === "cards" ? cards() : table()}
            </Show>
          </div>
        </AppWorkspace.Main>

        <AppWorkspace.Detail id="todo-detail" open={Boolean(selected() || detailError())} width="lg" viewTransitionName="todo-detail-shell">
          <Show when={selected()} keyed>
            {(todo) => (
              <DetailPanel>
                <DetailPanel.Header
                  title={todo.title}
                  icon="ti ti-checklist"
                  subtitle={<StatusBadge tone={statusTone(todo)} label={statusLabel(todo)} />}
                  actions={
                    <IconButtonLink href={todoHrefWith(source(), { selectedId: null })} navigation="enhanced" scroll="preserve" onNavigate={handleNavigate} variant="ghost" size="sm" label={t().closeDetails}>
                      <i class="ti ti-x" aria-hidden="true" />
                    </IconButtonLink>
                  }
                />
                <DetailPanel.Body scrollPreserveKey={`todo-detail-${todo.id}`}>
                  <DetailPanel.Summary title={t().overview}>
                    <DescriptionList
                      layout="rows"
                      size="sm"
                      items={[
                        { term: t().status, description: statusLabel(todo) },
                        { term: t().permission, description: <span class="capitalize">{t()[todo.permission]}</span> },
                      ]}
                    />
                    <Show when={todo.permission !== "read"}>
                      <DetailPanel.Action
                        title={t().editTodo}
                        leading={<i class="ti ti-pencil" aria-hidden="true" />}
                        onClick={() => void prompts.dialog<void>(
                          (close) => <EditTodoDialog todo={todo} close={() => close()} afterSaved={reconcileAfterWrite} />,
                          { title: t().editTodo, icon: "ti ti-pencil", size: "small" },
                        )}
                      />
                    </Show>
                  </DetailPanel.Summary>

                  <DetailPanel.Group label={t().todo}>
                    <Section size="sm" title={t().status} icon="ti ti-circle-check">
                      <div class="flex items-center justify-between gap-4">
                        <div>
                          <p class="text-sm font-medium text-primary">{todo.completed ? t().completed : t().ready}</p>
                          <p class="mt-0.5 text-xs text-dimmed">
                            {todo.completed ? t().reopenHint : t().completeHint}
                          </p>
                        </div>
                        <TodoCompletionToggle todo={todo} afterSaved={reconcileAfterWrite} />
                      </div>
                    </Section>
                  </DetailPanel.Group>

                  <DetailPanel.Group label={t().collaboration}>
                    <Section size="sm" title={t().access} icon="ti ti-users">
                      <PermissionEditor
                        initialEntries={current()?.selectedAccess ?? []}
                        canEdit={todo.permission === "admin"}
                        allowPublic={false}
                        allowAuthenticated={false}
                        grantAccess={async (principal: Principal, permission) => {
                          if (principal.type !== "user" && principal.type !== "group") {
                            throw new Error(t().principalError);
                          }
                          const response = await apiClient[":id"].access.$post({
                            param: { id: todo.id },
                            json: { principal, permission },
                          });
                          if (!response.ok) throw new Error(await errorMessage(response, t().changeAccessFailed));
                          const entry = (await response.json()) as AccessEntry;
                          void reconcileAfterWrite().catch(() => undefined);
                          return entry;
                        }}
                        updateAccess={async (accessId, permission) => {
                          const response = await apiClient[":id"].access[":accessId"].$patch({
                            param: { id: todo.id, accessId },
                            json: { permission },
                          });
                          if (!response.ok) throw new Error(await errorMessage(response, t().changeAccessFailed));
                          void reconcileAfterWrite().catch(() => undefined);
                        }}
                        revokeAccess={async (accessId) => {
                          const response = await apiClient[":id"].access[":accessId"].$delete({
                            param: { id: todo.id, accessId },
                          });
                          if (!response.ok) throw new Error(await errorMessage(response, t().changeAccessFailed));
                          void reconcileAfterWrite().catch(() => undefined);
                        }}
                      />
                    </Section>
                  </DetailPanel.Group>

                  <DetailPanel.Group label={t().history}>
                    <Section size="sm" title={t().timeline} icon="ti ti-history" collapsible defaultOpen>
                      <DescriptionList
                        layout="rows"
                        size="sm"
                        items={[
                          { term: t().created, description: <Format.DateTime value={todo.createdAt} timeZone={props.timeZone} /> },
                          { term: t().updated, description: <Format.DateTime value={todo.updatedAt} timeZone={props.timeZone} /> },
                        ]}
                      />
                    </Section>
                  </DetailPanel.Group>
                </DetailPanel.Body>
              </DetailPanel>
            )}
          </Show>
          <Show when={!selected() && detailError()}>
            {(message) => (
              <DetailPanel>
                <DetailPanel.Header
                  title={t().unavailable}
                  icon="ti ti-alert-circle"
                  actions={
                    <IconButtonLink href={todoHrefWith(source(), { selectedId: null })} navigation="enhanced" scroll="preserve" onNavigate={handleNavigate} variant="ghost" size="sm" label={t().closeDetails}>
                      <i class="ti ti-x" aria-hidden="true" />
                    </IconButtonLink>
                  }
                />
                <DetailPanel.Body>
                  <NoticeCard tone="danger" title={t().unavailable} detail={message()} />
                </DetailPanel.Body>
              </DetailPanel>
            )}
          </Show>
        </AppWorkspace.Detail>
      </AppWorkspace.Content>
    </AppWorkspace>
  );
}
