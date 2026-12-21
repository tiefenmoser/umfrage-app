import { appAccess, defineApp } from "@k2b/cloud";
import { TODO_NOTIFICATIONS } from "./notifications";

export const app = defineApp({
  id: "todos",
  name: "Todos",
  icon: "ti ti-checklist",
  description: "Create, share, and complete focused tasks.",
  presentation: {
    baseLocale: "en",
    translations: { de: { name: "Aufgaben", description: "Aufgaben erstellen, teilen und erledigen." } },
  },
  appearance: {
    accent: "#2563eb",
    background: { from: "#dbeafe", to: "#eff6ff", angle: 135, strength: 12 },
  },
  basePath: "/app/todos",
  baseUrl: process.env.TODOS_BASE_URL ?? "http://app-todos:3000",
  routes: ["/api/todos", "/app/todos", "/public/todos"],
  // Every signed-in identity may open the app; each todo still checks its own grants.
  access: appAccess.signedIn(),
  nav: {
    href: "/app/todos",
    match: "/app/todos",
    section: "primary",
    requiresAuth: true,
  },
  widgets: [
    {
      id: "open",
      path: "/api/todos/widget/open",
      presentation: { defaultZone: "focus", defaultSpan: "standard" },
    },
  ],
  openapi: "/api/todos/openapi.json",
  settings: {
    "todos.completion_notifications_enabled": {
      kind: "boolean",
      label: "Completion notifications",
      description: "Notify a todo creator when another person completes it.",
      default: true,
      presentation: { translations: { de: {
        label: "Benachrichtigungen bei Erledigung",
        description: "Benachrichtigt die erstellende Person, wenn jemand anderes die Aufgabe erledigt.",
      } } },
    },
  },
  notifications: TODO_NOTIFICATIONS,
});

export const { ssr, plugin } = app;
