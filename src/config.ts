import { appAccess, defineApp } from "@k2b/cloud";
import { FORM_NOTIFICATIONS } from "./notifications";

export const APP_ID = "forms";

/** Anonymous-facing pages live under their own prefix; logs redact everything below it. */
export const SHARE_PREFIX = "/share/forms";

/**
 * Paths a visitor without a Cloud account reaches: the page behind a share link
 * and its three API endpoints. They skip only the app gate; each route still
 * decides who may do what (anonymous forms admit anyone, tracked forms require
 * a user). Hono route templates, matched against the full request path.
 */
export const PUBLIC_ROUTES = [
  `${SHARE_PREFIX}/:token`,
  "/api/forms/public/:token",
  "/api/forms/public/:token/responses",
  "/api/forms/public/:token/responses/mine",
] as const;

export const app = defineApp({
  id: APP_ID,
  name: "Forms",
  icon: "ti ti-forms",
  description: "Create forms, share them by link and evaluate the answers.",
  presentation: {
    baseLocale: "en",
    translations: { de: { name: "Umfragen", description: "Umfragen erstellen, per Link teilen und die Antworten auswerten." } },
  },
  appearance: {
    accent: "#7c3aed",
    background: { from: "#ede9fe", to: "#f5f3ff", angle: 135, strength: 12 },
  },
  basePath: "/app/forms",
  baseUrl: process.env.FORMS_BASE_URL ?? "http://app-forms:3000",
  routes: ["/api/forms", "/app/forms", SHARE_PREFIX, "/public/forms"],
  // Every signed-in identity except guests may create forms; each form still checks its own grants.
  access: appAccess.noGuests({ publicRoutes: PUBLIC_ROUTES }),
  nav: {
    href: "/app/forms",
    match: "/app/forms",
    section: "primary",
    requiresAuth: true,
  },
  widgets: [
    {
      id: "open",
      path: "/api/forms/widget/open",
      presentation: { defaultZone: "focus", defaultSpan: "standard" },
    },
  ],
  openapi: "/api/forms/openapi.json",
  settings: {
    "forms.max_responses_per_form": {
      kind: "number",
      label: "Responses per form",
      description: "A form accepts no further responses once it holds this many.",
      default: 10_000,
      min: 1,
      max: 10_000,
      integer: true,
      presentation: {
        translations: {
          de: {
            label: "Antworten pro Formular",
            description: "Ein Formular nimmt keine weiteren Antworten an, sobald es so viele hat.",
          },
        },
      },
    },
    "forms.results_notifications_enabled": {
      kind: "boolean",
      label: "Results notifications",
      description: "Notify the creator of a form when its results are ready.",
      default: true,
      presentation: {
        translations: {
          de: {
            label: "Benachrichtigung bei Ergebnissen",
            description: "Benachrichtigt die erstellende Person, sobald die Ergebnisse eines Formulars bereitstehen.",
          },
        },
      },
    },
  },
  notifications: FORM_NOTIFICATIONS,
});

export const { ssr, plugin } = app;
