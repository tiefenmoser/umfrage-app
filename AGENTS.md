# Cloud app starter

This repository is a standalone Cloud application. Read the current `cloud-dev`
Agent Skill and query `cloud-dev-mcp` before changing Cloud contracts.

- Keep the application independently buildable and use only documented package exports.
- `src/service` owns domain rules and resource authorization. API, SSR, widgets,
  and capabilities must call the same permission-aware service.
- SSR owns authorized initial data. Islands own only browser interaction.
- Prefer `@k2b/ui` primitives and semantic tokens over application-owned controls.
- Keep migrations idempotent and send notifications only after domain commits.
- Run `bun run check`, `bun run build`, and the documented gateway smoke test
  before committing. Use Conventional Commits and do not include author mentions.
