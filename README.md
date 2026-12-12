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
   checkout is needed.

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

To test the production bundle locally, run `bun run build` followed by
`bun run start`. Stop the development process first; both use the same port
and `.env.local`. Use `bun run image` to build the container image.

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

Then open the app through the gateway and check your changes. For a quick
route check, `/app/todos` redirects unauthenticated visitors to sign-in and
`/public/todos/app.css` returns 200. Additional test and image commands are in
[`package.json`](package.json).

This is a learning template: live updates and completion notifications are
best-effort after saving; failed notification delivery has no durable retry.

## License

AGPL-3.0-or-later
