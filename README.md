# Forms (Umfragen)

A Cloud application for surveys. People create forms with different kinds of
questions and share a link. Respondents answer without a Cloud account, or,
if the form says so when it is created, with their account. At the due date
the form closes and its responses are evaluated into charts. The full data can
be downloaded as JSON.

## Documentation and agent skill

Use the **[official Cloud documentation](https://cloud.k2b.dev)** for platform
setup, APIs, UI patterns, and deployment. This README covers only this app.
The design and its decisions are in [`docs/forms-app-plan.md`](docs/forms-app-plan.md).

Working with a coding agent? Install the **cloud-dev** skill from the **Agents**
dialog in the documentation footer and connect `cloud-dev-mcp` to
`https://cloud.k2b.dev/_fibel/mcp`.

## Run locally

You need Bun and a running Cloud development stack with Core, gateway,
Postgres, Valkey, and NATS JetStream. See the
[deployment requirements](https://cloud.k2b.dev/en/docs/operations/deployment-requirements).

1. Install the dependencies. The pinned packages match Cloud 0.94
   (`@k2b/cloud` 0.86.0); move them together with your target deployment.

   ```sh
   bun install --frozen-lockfile
   bun run setup
   ```

2. Edit `.env.local`: set `DATABASE_URL`, `REDIS_URL`, and `APP_SECRET` for
   your development stack. `setup` copies [`.env.example`](.env.example)
   without overwriting an existing file. Make sure the gateway can reach
   `FORMS_BASE_URL`. Never commit credentials.

3. Start the app and open [Forms](http://localhost:3000/app/forms).

   ```sh
   bun run dev
   ```

The app registers itself with Cloud and creates its schema `forms` on start.

**Coming from the starter?** This repository used to be the Todo starter. Its
schema `todos` is not touched by this app. Once no other app uses it, remove it
by hand: `DROP SCHEMA IF EXISTS todos CASCADE;`.

On Windows, `bun run build` and `bun run test:ssr` stop with "Variant builds did
not find island entry" because `@k2b/ssr` 0.25.0 compares Windows paths with
POSIX paths. Run those two commands in WSL, Linux, or macOS. In WSL, use a
checkout with its own `bun install`: `node_modules` installed on Windows lack
the Linux binary of `@napi-rs/canvas` that the build needs.

## How the app behaves

- **Who may do what.** Every signed-in person except guests can create forms
  (`appAccess.noGuests()` in [`src/config.ts`](src/config.ts)). The creator
  manages the form and can share it with people and groups:
  *read* sees the form and its results, *write* edits, publishes, closes and
  exports, *admin* also shares, renews the link, sees who answered a tracked
  form, and deletes. API, pages and the lifecycle all call the same services
  in [`src/service/`](src/service/).
- **Share link.** Publishing creates a random link (`/share/forms/<token>`).
  Only its hash is used to look it up; the token itself is stored encrypted so
  editors can copy it again. Renewing the link stops the old one at once. A
  malformed, unknown or revoked link and a draft all answer the same 404.
  The link page and the three `/api/forms/public/:token…` endpoints are the
  app's only public routes; anonymous pages have their own `/share/forms`
  prefix, below which Cloud's logs redact the whole path.
- **Anonymous forms** (the default) never store a user, IP address or browser
  signature with a response. A database check enforces that anonymous
  responses carry no user. Repeat answers are limited only by a rate limit and
  by a note in the respondent's own browser, which the server never reads.
- **Rate limits** on submissions and edits: 20 per 10 minutes for a signed-in
  account, 300 per 10 minutes and IP address for visitors, so people behind one
  shared address (an office, a class) can all answer.
- **Tracked forms** can only be answered with a Cloud account. Each account
  answers once and may change its response until the due date. Visitors
  without a session are sent to sign in and back. Who answers cannot change
  once the form is published, so what a respondent was told stays true.
- **Lifecycle.** A form needs a future due date to publish. Responses are
  refused after the due date even before the scan (every minute) closes the
  form. Editors may close a form early or reopen it with a new due
  date. Published questions keep their type, so answers stay comparable across
  versions; every response records the version it answered. Answers to questions
  a newer version no longer has are dropped when a respondent sends or changes
  a response. A multiple-choice question that asks for more choices than it has
  options cannot be published.
- **Results.** Until a form closes, collaborators see only the response count.
  After closing, the scan hands the form to the `forms:results` job
  (`@k2b/sync`, one coalesced job per form). The job evaluates the responses
  once, stores the summary and, after that commit, notifies the form's creator
  (unless `forms.results_notifications_enabled` is off or the creator may no
  longer read the form). "Responses over time" counts days in Cloud's time zone
  (`app.timezone`); `summary.timeZone` names it. A failed run is
  retried over about four hours; after the last attempt the form is marked in
  `forms.result_failures` and left alone until it is closed or reopened again.
  If the stored summary is missing or outdated, the results page computes it on
  demand and says so.
- **Export.** Editors of a closed form open "Export…" on the results page. The
  dialog asks what the file holds, then downloads it or saves it to an app.
  `GET /api/forms/:id/export` streams `forms.export/v1` JSON: the form, every
  published version and the summary, plus all responses unless
  `responses=false`. Respondents of tracked forms are named only with
  `respondents=true`, which needs *admin* (`403` otherwise). `includes` in the
  file says what was chosen. Every request with `respondents=true`, refused ones
  too, is recorded in the Cloud audit log as `forms.form.respondents.export`;
  if that record cannot be written, the export fails.
  `GET /api/forms/:id/responses` follows the same rules, page by page, and is
  recorded as `forms.form.respondents.view`.
- **Settings.** `forms.max_responses_per_form` (default 10 000) and
  `forms.results_notifications_enabled`.
- **Extending.** New question types are one domain module in
  [`src/domain/question-types/`](src/domain/question-types/) (validation and
  evaluation) plus one entry in
  [`src/frontend/question-types.tsx`](src/frontend/question-types.tsx)
  (editor, answer control, result view). New kinds of forms are entries in
  [`src/domain/form-kinds.ts`](src/domain/form-kinds.ts). The stored
  definition carries a `schemaVersion` with an upcaster for later changes.

## Before committing

```sh
bun run check
bun run build      # WSL, Linux or macOS
bun run test:ssr   # WSL, Linux or macOS
```

`bun run check` runs the type check and every test file in its own module
registry (`bun test --isolate`), because the service and route tests replace
modules. `tests/postgres.test.ts` runs only when `CLOUD_TEST_DATABASE_URL` names
a throwaway Postgres database ending in `_test`. Then open the app through the gateway: `/app/forms` redirects
unauthenticated visitors to sign-in, `/public/forms/app.css` returns 200, and
a share link opens without signing in.

## License

AGPL-3.0-or-later
