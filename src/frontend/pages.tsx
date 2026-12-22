import { auth, getDateConfig, getLocale, getUserBackedActor, type AuthContext } from "@k2b/cloud/server";
import { publicCloudOrigin, createLoginRedirectUrl } from "@k2b/cloud/shared";
import { Layout, MinimalLayout } from "@k2b/cloud/ssr";
import type { Context } from "hono";
import { ssr } from "../config";
import { FormIdSchema, FormListQuerySchema, ShareTokenSchema, type FormDetail } from "../contracts";
import { messages, type Messages } from "../i18n";
import { createFormContext, formAccessService, formsService, linksService, respondingService, resultsService } from "../service";
import FormEditor from "./FormEditor.island";
import FormFill from "./FormFill.island";
import FormResults from "./FormResults.island";
import FormShare from "./FormShare.island";
import FormsWorkspace from "./FormsWorkspace.island";
import type { FormTab, ListView } from "./frame";

type PageContext = Context<any>;

const timeZoneOf = (c: PageContext) => getDateConfig(c).timeZone ?? "UTC";
const contextOf = (c: PageContext) => createFormContext(auth.getAuthority(c), c.req.raw.signal);

const listTitle = (t: Messages) => ({ title: t.appName, href: "/app/forms" });

/** The origin people open a share link on: Cloud's configured address, else the request's. */
const shareOrigin = (c: PageContext): string => {
  const configured = (c.get("settings") as { app?: { url?: string } } | undefined)?.app?.url;
  if (configured) return publicCloudOrigin(configured);
  // Behind the gateway the request URL names the container; the forwarded host names the address people use.
  const host = c.req.header("x-forwarded-host")?.split(",")[0]?.trim();
  const proto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim() ?? "https";
  return host ? `${proto}://${host}` : new URL(c.req.url).origin;
};

/** `/app/forms`: the forms the person may see, filtered by state. `?new=1` opens the create dialog. */
export const listPage = ssr<AuthContext>(async (c) => {
  const { t } = messages.resolve([getLocale(c)]);
  const parsed = FormListQuerySchema.safeParse({ status: c.req.query("status") ?? undefined, query: c.req.query("q") ?? undefined });
  // An unknown filter shows every form rather than an error page.
  const query = parsed.success ? parsed.data : FormListQuerySchema.parse({});
  const result = await formsService.list({ ...query, ctx: contextOf(c) });
  if (!result.ok) return ssr.error(c, result.error.status);
  return () => (
    <Layout c={c} ui="v2" fullWidth title={[{ title: t.appName }]}>
      <FormsWorkspace
        items={result.data.items}
        total={result.data.total}
        view={query.status as ListView}
        openCreate={c.req.query("new") === "1"}
        timeZone={timeZoneOf(c)}
      />
    </Layout>
  );
});

/** Reads the form of a `/:id…` page; null when the id is malformed. */
const readForm = async (c: PageContext) => {
  const id = FormIdSchema.safeParse(c.req.param("id"));
  if (!id.success) return null;
  return formsService.read({ id: id.data, ctx: contextOf(c) });
};

const formTitle = (t: Messages, form: FormDetail, tab: FormTab) => [
  listTitle(t),
  { title: form.title, href: `/app/forms/${encodeURIComponent(form.id)}` },
  ...(tab === "questions" ? [] : [{ title: tab === "share" ? t.tabShare : t.tabResults }]),
];

/** `/app/forms/:id`: the questions of a form. */
export const editorPage = ssr<AuthContext>(async (c) => {
  const { t } = messages.resolve([getLocale(c)]);
  const result = await readForm(c);
  if (!result) return ssr.error(c, 404);
  if (!result.ok) return ssr.error(c, result.error.status);
  const form = result.data;
  return () => (
    <Layout c={c} ui="v2" fullWidth title={formTitle(t, form, "questions")}>
      <FormEditor form={form} timeZone={timeZoneOf(c)} />
    </Layout>
  );
});

/** `/app/forms/:id/share`: link, state, collaborators. Only editors see the link. */
export const sharePage = ssr<AuthContext>(async (c) => {
  const { t } = messages.resolve([getLocale(c)]);
  const result = await readForm(c);
  if (!result) return ssr.error(c, 404);
  if (!result.ok) return ssr.error(c, result.error.status);
  const form = result.data;
  const ctx = contextOf(c);
  const [link, access] = await Promise.all([
    form.permission === "read" ? Promise.resolve(null) : linksService.get({ id: form.id, ctx }),
    formAccessService.list({ formId: form.id, ctx }),
  ]);
  if (link && !link.ok) return ssr.error(c, link.error.status);
  if (!access.ok) return ssr.error(c, access.error.status);
  return () => (
    <Layout c={c} ui="v2" fullWidth title={formTitle(t, form, "share")}>
      <FormShare form={form} link={link?.data.link ?? null} access={access.data} origin={shareOrigin(c)} timeZone={timeZoneOf(c)} />
    </Layout>
  );
});

/** `/app/forms/:id/results`: the evaluation once the form closed. */
export const resultsPage = ssr<AuthContext>(async (c) => {
  const { t } = messages.resolve([getLocale(c)]);
  const result = await readForm(c);
  if (!result) return ssr.error(c, 404);
  if (!result.ok) return ssr.error(c, result.error.status);
  const form = result.data;
  const evaluation = form.status === "closed" ? await resultsService.results({ id: form.id, ctx: contextOf(c) }) : null;
  // A permission refusal ends the page; a failed evaluation reaches the island, which offers a retry.
  if (evaluation && !evaluation.ok && (evaluation.error.status === 403 || evaluation.error.status === 404)) {
    return ssr.error(c, evaluation.error.status);
  }
  return () => (
    <Layout c={c} ui="v2" fullWidth title={formTitle(t, form, "results")}>
      <FormResults
        form={form}
        results={evaluation?.ok ? evaluation.data : null}
        failed={evaluation !== null && !evaluation.ok}
        timeZone={timeZoneOf(c)}
      />
    </Layout>
  );
});

/**
 * `/share/forms/:token`: the page behind a share link, for everyone. A tracked form
 * sends a visitor without a session to sign in first and back here after. A malformed,
 * unknown or revoked token and a draft all answer the same 404.
 */
export const fillPage = ssr<AuthContext>(async (c) => {
  const token = ShareTokenSchema.safeParse(c.req.param("token"));
  if (!token.success) return ssr.error(c, 404);
  const user = getUserBackedActor(c);
  const result = await respondingService.readPublic({ token: token.data, respondent: user ? { userId: user.id } : null });
  if (!result.ok) return ssr.error(c, result.error.status);
  const loginUrl = createLoginRedirectUrl(c.req.url);
  if (result.data.responseMode === "tracked" && result.data.accepting && !result.data.signedIn) return c.redirect(loginUrl);
  // The link is the key to the form: no referrer carries it to another site, and no search engine keeps it.
  // `same-origin` keeps the real Origin on the page's own writes, which Cloud's origin guard checks.
  c.header("Referrer-Policy", "same-origin");
  c.header("X-Robots-Tag", "noindex, nofollow");
  return () => (
    <MinimalLayout c={c} ui="v2" measure="task">
      <FormFill token={token.data} form={result.data} loginUrl={loginUrl} timeZone={timeZoneOf(c)} />
    </MinimalLayout>
  );
});
