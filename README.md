# Cloud app starter

A small Todo app to use as a starting point for your own Cloud application.
Create, edit, share, and complete tasks in a `@k2b/ui` workspace with search and
live updates, plus card and table views. The app also demonstrates permissions,
notifications, settings, widgets, and AI capabilities.

## Documentation and agent skill

Use the **[official Cloud documentation](https://cloud.k2b.dev)** for platform
setup, APIs, UI patterns, and deployment. This README covers only this starter.

Working with a coding agent? Install the **cloud-dev** skill from the **Agents**
dialog in the documentation footer. Follow the
[agent setup guide](https://cloud.k2b.dev/en/docs/build/getting-started#work-with-a-coding-agent)
and connect `cloud-dev-mcp` to `https://cloud.k2b.dev/_fibel/mcp` so your agent
can consult the current documentation.

## Run locally

Choose **Use this template** on
[GitHub](https://github.com/k2b-dev/cloud-app-starter) to create your own repository,
then clone it and open its directory in a terminal.

You need Bun and a running Cloud development stack with Core, gateway,
Postgres, Valkey, and NATS JetStream. See the
[deployment requirements](https://cloud.k2b.dev/en/docs/operations/deployment-requirements).

1. Install the dependencies. Cloud and `@k2b/ui` come from npm; no Cloud source
   checkout is needed. The pinned packages match Cloud 0.94 (`@k2b/cloud`
   0.86.0); move them together with your target deployment.

   ```sh
   bun install --frozen-lockfile
   bun run setup
   ```

2. Edit `.env.local`: set `DATABASE_URL`, `REDIS_URL`, and `APP_SECRET` for
   your existing development stack. `setup` copies [`.env.example`](.env.example)
   without overwriting an existing file or creating a Cloud deployment.

   The defaults run the app on port 3002 alongside Docker Desktop. Adjust
   `NATS_SERVERS` and `SYNC_NAMESPACE` to match your stack, and make sure the
   gateway can reach `TODOS_BASE_URL`. Never commit credentials.

3. Start the app and open [Todos](http://localhost:3000/app/todos).

   ```sh
   bun run dev
   ```

The app registers itself with Cloud; no compose-file entry is needed.

On Windows, `bun run build` and `bun run test:ssr` stop with "Variant builds did
not find island entry" because `@k2b/ssr` 0.25.0 compares Windows paths with
POSIX paths. Run those two commands in WSL, Linux, or macOS until a fixed
`@k2b/ssr` is released; `bun run check` and `bun run dev` are not affected.

To test the production bundle locally, run `bun run build` followed by
`bun run start`. Stop the development process first; both use the same port
and `.env.local`. Use `bun run image` to build the container image.

## How the starter behaves

- **Sign-in.** Every page and API route requires a signed-in person or credential
  (`appAccess.signedIn()` in [`src/config.ts`](src/config.ts)). Static files
  under `/public/todos/` stay public.
- **Permissions.** Each request gets one permission context
  ([`src/service/context.ts`](src/service/context.ts)); API, SSR, live updates,
  and capabilities call the same service. Writes lock the todo and check
  `write` (or `admin` for sharing) inside the same transaction. A credential's
  `todos` scope caps every permission, and a key bound to one todo reaches
  only that todo. Agent and standalone service accounts act with their own
  grants.
- **Sharing.** The last person or account who can manage a todo cannot be
  removed or lowered; the API answers `409 LAST_MANAGER`. Resource-bound keys
  do not count as managers.
- **Live updates.** The workspace follows `/api/todos/live` (`defineLive()` in
  [`src/service/live.ts`](src/service/live.ts)). Each change publishes only
  the todo ID; the page reloads its authorized snapshot. New todos and sharing
  changes refresh who follows what. When the connection fails, the workspace
  offers Retry and Reload.
- **Assistant.** `todo.set-completed` targets one todo (`target: "todo"`), so its
  input holds only `completed` and `expectedUpdatedAt`. It declares
  `policy: { silent: "shared" }` because everyone who shares the todo sees the
  new status. In Cloud 0.94 the first call still shows a review, and the person
  may remember the answer for that todo.
- **Search** opens with <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd>. The API is
  rate limited.

## Make it yours

Start with [`src/config.ts`](src/config.ts) for the app declaration,
[`src/service/`](src/service/) for permission-aware behavior, and
[`src/frontend/`](src/frontend/) for the interface. Follow the
[application guide](https://cloud.k2b.dev/en/docs/build/getting-started)
when adapting the starter.

Before committing, run:

```sh
bun run check
bun run build
```

`bun run check` runs the type check and every test file in its own module
registry (`bun test --isolate`), because the service tests replace modules.
Then open the app through the gateway and check your changes. For a quick
route check, `/app/todos` redirects unauthenticated visitors to sign-in and
`/public/todos/app.css` returns 200. Additional test and image commands are in
[`package.json`](package.json).

This is a learning template: live updates are written in the same transaction
as the change, but completion notifications are best-effort after saving, and
failed notification delivery has no durable retry.

## License

AGPL-3.0-or-later
