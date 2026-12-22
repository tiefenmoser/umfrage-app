# Plan: Forms app (replaces the Todo starter)

Status: implemented (2026-12-21), not yet verified against a running Cloud.
All seven open questions were decided with their defaults. Deviations from
this plan are listed in "Implementation notes" at the end.

Basis: `@k2b/cloud` 0.86.0 / `@k2b/ui` 0.74.0 as installed. The `cloud-dev-mcp`
documentation server returned *Bad Gateway* while this plan was written, so the
platform claims below come from the installed package source and types.
Phase 0 re-verifies them against the documentation.

## 1. Goal

Signed-in Cloud users create forms (Google Forms-like) and share them by link.
Respondents need **no Cloud account**. A form explicitly created as **tracked**
can only be filled out with a Cloud account, and records who answered. At the
form's **due date** it closes, the responses are evaluated and shown as
charts, and they can be exported as **JSON**. New question types and new *kinds*
of forms (quiz, poll, registration, …) must be addable without schema rewrites.

## 2. Key decisions

### 2.1 Two separate access concepts

| Who | Mechanism | Grants |
| --- | --- | --- |
| **Collaborators** (owner, editors, viewers of a form and its results) | Cloud grants, same pattern as the starter's `todo_access`: `forms.form_access(form_id, access_id)` plus a `formRule` with `read` / `write` / `admin` | `read`: view form and results · `write`: edit draft, close, view raw responses and export (after closing) · `admin`: sharing, delete, see respondent identities in tracked forms (responses list and export) |
| **Respondents** | An unguessable, revocable **share token** in the link `/share/forms/:token` | Only: read the published form and submit a response. No access to results. |

The share token is the "share without a Cloud account" path. It is a
credential (contract §9): looked up by `sha256(token)`, stored encrypted so
managers can display it again, and rotating it revokes the old link.

### 2.2 Response modes (`response_mode`, chosen at creation)

- **anonymous** (default): anyone with the link may submit. The response stores
  **no user ID, no IP, no user agent, even if the respondent happens to be
  signed in**. Rate limits keep the IP, or the account ID
  of a signed-in person, as a short-lived counter key that names neither the
  form nor the response.
- **tracked**: submitting requires `auth.requireUser()`. Without a session the
  page redirects to sign-in and back. The response stores `user_id`, and
  `UNIQUE (form_id, user_id)` allows one response per account.
- The mode is **immutable once the form is published**. Otherwise a switch
  could record the account of someone who was told the form is anonymous. The fill page
  states the mode plainly ("Your answers are anonymous" / "Your name is
  recorded with your answers").

### 2.3 Extensibility: two registries plus a versioned definition

**Question-type registry**, `src/domain/question-types/<type>.ts`: plain
modules (no Hono), shared by the service and the islands:

```ts
type QuestionType<Config, Answer, Summary> = {
  id: string;                         // "single_choice"
  configSchema: z.ZodType<Config>;    // options, min/max, required, …
  answerSchema: (c: Config) => z.ZodType<Answer>;
  validate: (c: Config, a: Answer) => Result<Answer>;  // server is the authority
  aggregate: (c: Config, answers: Iterable<Answer>) => Summary; // evaluation
  summarySchema: z.ZodType<Summary>;
  exportValue: (c: Config, a: Answer) => unknown;      // stable JSON shape
};
```

Browser-only parts (editor, fill input, results view and chart mapping) live in
a matching `src/frontend/question-types/<type>.tsx` registry keyed by the same
`id`. A test asserts that both registries have the same IDs.

Initial types: `short_text`, `long_text`, `single_choice`, `multiple_choice`,
`dropdown`, `linear_scale`, `rating`, `number`, `date`. Later candidates:
`checkbox_grid`, `ranking`, `file_upload` (the last needs `storage` and
permission checks before every storage operation).

**Form-kind registry**, `src/domain/form-kinds/<kind>.ts`:
`{ id, allowedQuestionTypes, settingsSchema, evaluate(definition, summaries) }`.
Only `survey` ships first. `quiz` (correct answers and a score), `poll` (single
question, optionally public results) and `registration` (capacity) each become
one new file, with no migration.

**Definition**: JSONB `{ schemaVersion, kind, settings, sections[], questions[] }`.
Each question has a **stable ID** that never changes once published.
Upcasters `vN → vN+1` run on read, so old definitions stay readable.

**Versioning**: publishing freezes a row in `form_versions`, and each response
records the `form_version` it answered. Edits after publishing create a new
version. Questions may be added or hidden, but a question's type cannot change
once it has answers.

### 2.4 Lifecycle and due date

`draft → open → closed → evaluated`.

- `due_at` in the database is the **source of truth**. A submit locks the form
  row (`FOR SHARE`) inside its transaction and checks
  `status = 'open' AND now() < due_at`.
- A bounded **scan** (`startRuntimeInterval`, every 60 s) closes expired forms
  (`LIMIT 100 … FOR UPDATE SKIP LOCKED`) and hands every closed form with
  pending results work to the `forms:results` job, paged by id with the
  coalesced key `form:<id>`. The database is the state; resubmitting each
  tick is harmless, and a job lost or expired in the broker is handed over
  again.
- The **`forms:results` job** locks the form row, evaluates the responses in
  bounded keyset batches with each type's `aggregate()` unless a current
  result exists, and writes `forms.results(form_id, computed_at, summary jsonb)`.
  After that commit it sends one "results ready" notification to the form's
  creator, if they may still read the form, with the idempotency key
  `results-ready:<form>:<computedAt>`.
- Collaborators with `write` can close a form early (same close-and-evaluate
  path) or reopen it (the old results are marked stale).

### 2.5 Evaluation and visuals (`@k2b/ui/charts`)

| Question type | Visual |
| --- | --- |
| single_choice / dropdown | `hbar`: count and % per option |
| multiple_choice | `hbar`: % of respondents per option (noting that totals exceed 100 %) |
| linear_scale / rating | bar distribution plus mean/median stat tiles |
| number | `histogram` plus `boxplot`, min/max/mean |
| date | `line` or `calendar` heatmap |
| short / long text | answer count plus a paginated answer list (no chart) |
| form overview | stat tiles (responses, completion per question) plus `line` of responses over time |

Each type has a typed `Summary`. The chart mapping lives only in the frontend
registry, so the exported summary is independent of presentation.

### 2.6 JSON export

`GET /api/forms/:id/export` (requires `write`) streams one JSON document using
keyset pagination underneath:

```json
{
  "schema": "forms.export/v1",
  "form": { "id": "…", "kind": "survey", "title": "…", "responseMode": "tracked", "dueAt": "…" },
  "versions": [{ "version": 1, "definition": { } }],
  "summary": { "computedAt": "…", "questions": { "<questionId>": { } } },
  "responses": [
    { "id": "…", "version": 1, "submittedAt": "…",
      "respondent": { "userId": "…", "displayName": "…" },
      "answers": { "<questionId>": "…" } }
  ]
}
```

The results page does not offer the file directly. "Export…" opens a dialog
that asks what the file holds: single responses (`responses`, default `true`)
and names of respondents (`respondents`, default `false`). `includes` in the
document records the choice; without responses the `responses` key is absent.

`respondent` is filled only in tracked forms, only with `respondents=true`, and
only for callers with `admin`; others who ask for it get `403`.
Anonymous forms never have it, because it was never stored.

Every export that asks for names is written to the Cloud audit log before the
first byte (`forms.form.respondents.export`), refused attempts included. If the
audit record cannot be written, the export fails. Exports without names are not
audited. `GET /:id/responses` follows the same rules: `respondents=true` needs
`admin`, and each page with names is audited as `forms.form.respondents.view`.

### 2.7 Limits (Cloud settings with defaults)

Per form: 200 questions, 100 options per question, 256 KiB definition, 10,000
responses (a setting). Answers: short text 500 chars, long text 10,000 chars.
Public routes: 20 submits per signed-in account and 300 per IP (visitors) per
10 min, and 120 reads per IP and minute. Export
batch size 1,000. List page size max 100. Scan: 100 forms closed per tick.

## 3. Routes and surfaces

App ID **`forms`** (German display name "Umfragen"; see the open questions):
`routes: ["/api/forms", "/app/forms", "/public/forms"]`,
`access: appAccess.noGuests({ publicRoutes: ["/share/forms/:token", "/api/forms/public/:token", "/api/forms/public/:token/responses", "/api/forms/public/:token/responses/mine"] })`
(see open question 6). The public routes skip only this app gate, and
`auth.requireUser()` admits any user-backed actor, so guest accounts can still
answer tracked forms through the link.

Signed-in pages (`Layout`):
- `/app/forms`: workspace (my forms and forms shared with me, with status, due date, response count)
- `/app/forms/:id/edit`: builder (sections, questions, reorder, settings, due date, mode)
- `/app/forms/:id/share`: share link (copy, rotate) and collaborators
- `/app/forms/:id/results`: evaluation dashboard and export dialog (only the response count before closing)

Public page (`MinimalLayout ui="v2"`, task layout, which the package documents for "a visitor page, a form"):
- `/share/forms/:token`: fill page. A tracked form sends a visitor without a session to sign-in. A closed form shows "This form is closed".

HTTP API (`/api/forms`, `rateLimit()`, `v()`, `respond()`, OpenAPI):
- `GET /` · `POST /` · `GET|PATCH|DELETE /:id` · `PUT /:id/definition`
- `POST /:id/publish` · `POST /:id/close` · `POST /:id/reopen`
- `GET|POST|DELETE /:id/links` (share token)
- `GET|POST|PATCH|DELETE /:id/access` (collaborators, `lockAccessMutationAuthority` + `ensureManagerRemains`)
- `GET /:id/responses` (paged, `write`) · `GET /:id/results` · `GET /:id/export`
- Public: `GET /public/:token` · `POST /public/:token/responses` (`rateLimit({ keyBy: "ip" })`, Origin guard; a tracked form answers `401` before any write)
- Tracked only: `GET|PUT /public/:token/responses/mine` (`requireUser`, edit one's own response; same open-and-before-due check under the form lock)
- `/:id/responses`, `/:id/results`, and `/:id/export` answer only when `status IN ('closed','evaluated')`. Before that, `GET /:id` carries just the response count (open question 4). `respondent` fields need `admin` on every one of them.

Platform:
- Live updates (`defineLive`): publish form IDs only, for response counts and status in the workspace
- Notifications: `results_ready` (on by default), `new_response` (off by default)
- Widget: "Open forms" (count of open forms and the next due date)
- Capabilities (later): Type `form`, Query `forms.results` for the Assistant

## 4. Data model (schema `forms`, idempotent migration)

```
forms.forms          id, kind, title, description, status, response_mode,
                     due_at, closed_at, current_version, settings jsonb,
                     created_by → auth.users, created_at, updated_at
forms.form_versions  (form_id, version) PK, definition jsonb, published_at
forms.form_access    (form_id, access_id → auth.access) PK
forms.share_links    id, form_id, token_hash UNIQUE, token_encrypted,
                     created_by, created_at, revoked_at
forms.responses      id, form_id, form_version, response_mode, user_id NULL → auth.users,
                     answers jsonb, submitted_at, updated_at
                     CHECK ((response_mode = 'anonymous') = (user_id IS NULL))
                     UNIQUE (form_id, user_id) WHERE user_id IS NOT NULL
                     user_id FK ON DELETE CASCADE (see below)
forms.results        form_id PK, form_version, summary jsonb, computed_at, stale,
                     notified_at
forms.result_failures form_id PK, failed_at   (results job failed for good)
```

Indexes: `forms (due_at) WHERE open` and `forms (id) WHERE closed` for the
scan, `forms (updated_at DESC, id)`,
`responses (form_id, submitted_at, id)` for keyset paging, and
`form_access (access_id)`.

The service enforces the anonymous invariant. The copied `response_mode`
column with its CHECK backs it up in the database.

`responses.user_id` uses `ON DELETE CASCADE`. `SET NULL` would break the
CHECK, and `RESTRICT` could block Cloud from deleting a user. When a Cloud
account is deleted, its tracked answers go with it, and later evaluations and
exports no longer include them. The `forms.results` snapshot from before the
deletion is kept, so the export's `summary` can count responses that no
longer appear in `responses`; the export documents this. `forms.created_by`
is nullable with `ON DELETE SET NULL`: management comes from grants, and
`ensureManagerRemains()` keeps at least one manager.

## 5. Phases

### Phase 0: verify assumptions (spike, no product code)
1. Re-read the contracts in `cloud-dev-mcp` once it responds: `publicRoutes`, `sessionlessRoutes`, `MinimalLayout`, jobs `at`, `defineLive`, charts.
2. Through the gateway: does `/share/forms/:token`, listed in `publicRoutes` and declared in `routes`, render **without a session**? (Decided after reading the docs: anonymous pages use their own `/share/<app>` prefix.)
3. Confirm that `MinimalLayout` renders without a session (it appears to read only locale, time zone, and theme cookies).
4. Check whether the job broker caps the delay (`at` / `delayMs`).

### Phase 1: remove the Todo starter and leave a skeleton that builds
Remove or rename everything containing `todo` (`git grep -il todo`):
- `src/data/todos.ts`, `src/service/{todos,access,rules,context,live,live-channels,index}.ts`, `src/frontend/{TodosWorkspace.island.tsx,page.tsx,index.ts}`, `src/api/{index,client}.ts`, `src/capabilities.ts`, `src/contracts.ts`, `src/i18n.ts`, `src/live-events.ts`, `src/notifications.ts`, `src/view-state.ts`, `src/migrate.ts`, `src/styles/app.css`, `src/config.ts`, `src/index.ts`
- `tests/*` (todo-specific; adapt `fixtures.ts`, `setup.test.ts`, `platform-contracts.test.ts`)
- `package.json` (`name`, `APP_ID=todos` in `dev`/`build`/`test:ssr`, image `cloud-todos`), `.env.example` (`TODOS_BASE_URL` → `FORMS_BASE_URL`), `scripts/setup.ts`, `.gitignore`, `Dockerfile` (check), `README.md`

Result: an app `forms` with an empty workspace page, an empty API with OpenAPI,
and the migration schema `forms`. The startup migration **does not drop** the
old `todos` schema; the README explains how operators remove it by hand.
Commit: `refactor: replace todo starter with forms app skeleton`.

### Phase 2: domain core
Contracts (definition schema, both registries, the first nine question types),
migration, repositories, `formRule` and permission context, service (CRUD,
draft definition, publish and versioning, collaborators, share links). Tests:
the service including a **denied subject** at every entry, validation per
question type, definition upcasting.

### Phase 3: builder UI
`/app/forms`, `/app/forms/:id/edit`, `/app/forms/:id/share` with `@k2b/ui/v2`
primitives. SSR loads the authorized data; islands handle interaction only.
Preview mode for the fill view.

### Phase 4: public fill and submission
Token lookup, fill page (`MinimalLayout`), submit for both modes, editing one's
own tracked response until the due date, limits, IP rate limit, Origin guard.
Tests: invalid or revoked token, closed form, tracked form without a session
(`401`, no write), duplicate tracked submit, no `user_id` stored in anonymous
mode.

### Phase 5: due date, evaluation, notification
Scan, `forms:results` job, results snapshot, close and reopen,
`results_ready` notification after commit.

### Phase 6: results dashboard and JSON export
Charts per §2.5, streaming export per §2.6, `admin` gate for identities.

### Phase 7: polish
Live updates, widget, de/en i18n, capabilities (Type and Query), README and
OpenAPI, optional CLI module.

### Verification (every phase)
- `bun run check`.
- `bun run build` and `bun run test:ssr` **in WSL**: on Windows they fail because of the `@k2b/ssr` 0.25.0 path bug noted in the README.
- Gateway smoke test of every prefix: `/app/forms`, `/api/forms`, `/public/forms`, and the public token route with and without a session.
- Conventional Commits, without author mentions.

## 6. Open questions (proposed default in bold)

1. App ID: **`forms`** (display name "Umfragen" in German), or `umfrage`?
2. Can tracked respondents edit their response before the due date? **Yes: one response per account, editable until the due date.**
3. Duplicate prevention in anonymous mode? **Only the IP rate limit and a cookie-based "already submitted" hint. Real prevention would require tracking.**
4. Live results before the due date? **No: collaborators see only the response count, and can close early.**
5. Do respondents see results after closing? **Not initially. Later as a per-form setting (useful for `poll`).**
6. Who may create forms? **Every signed-in Cloud user except guests (`appAccess.noGuests`)**, or everyone signed in?
7. Is a due date required? **Yes, required to publish**, or optional with manual closing?


## Implementation notes (2026-12-21)

- **Checked against the documentation (2026-12-21):** public and anonymous
  access, app access and route policies. Consequences: the fill page moved to
  `/share/forms/:token`; `publicRoutes` lists exact templates instead of
  prefixes; signed-in pages reject with `ssr.access`; the fill page sends
  `Referrer-Policy: same-origin`; a malformed, unknown or revoked token and a
  draft give one unavailable state. The lifecycle and notification pages could
  not be read (server unavailable); notification deduplication by
  `idempotencyKey` was confirmed in the package source instead.
- **Lifecycle as a job.** Evaluation and the results notification run in the
  `@k2b/sync` job `forms:results`, as the platform contract makes the default.
  The 60-second scan only closes expired forms and submits pending ones.
  Retries: 8 attempts over about four hours; work and its coalescing claim
  are kept for a day. Before the last attempt ends in the dead letters, the
  form is marked in `forms.result_failures` and the scan leaves it out;
  closing or reopening it clears the marker. An invalid payload goes to the
  dead letters at once.
  Known gap: if the process dies or the acknowledgement times out during the
  last attempt, Sync dead-letters the run without calling `onError`. No marker
  is written, and the next scan starts a new series of attempts.
  Responses are refused after the due date at request time, so the scan's
  delay never admits a late answer.
- **Not built yet:** live updates of the list and results, assistant
  capabilities, a CLI module, and a paged list of single responses in the UI
  (the JSON export holds them). The form list shows at most 100 forms
  (`// k2b-ui gap` in the workspace).
- **Duplicate hint for anonymous forms:** a localStorage note per share token
  in the respondent's browser; the server never reads it.
- **Screens are drafts.** No HTML mockups were approved before porting; the
  screens follow the closest `@k2b/ui` recipes (`public-page`, `form`).
