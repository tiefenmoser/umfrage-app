import { notification } from "@k2b/cloud";
import { z } from "zod";
import { messages } from "./i18n";

export const FORM_NOTIFICATIONS = {
  resultsReady: notification({
    recipient: "user",
    label: "Form results ready",
    description: "Notifies the creator of a form when it closed and its results are evaluated.",
    presentation: {
      baseLocale: "en",
      translations: {
        de: {
          label: "Ergebnisse bereit",
          description: "Benachrichtigt die erstellende Person, sobald eine Umfrage geschlossen und ausgewertet ist.",
        },
      },
    },
    delivery: { recommended: ["browser", "email"] },
    data: z
      .object({
        formId: z.string().uuid(),
        title: z.string().trim().min(1).max(200),
        responses: z.number().int().nonnegative(),
      })
      .strict(),
    render: ({ formId, title, responses }, { locale }) => {
      const { t } = messages.resolve([locale]);
      return {
        title: t.resultsReadyNamed({ title }),
        body: t.resultsReadyBody({ count: responses }),
        targetHref: `/app/forms/${encodeURIComponent(formId)}/results`,
      };
    },
    email: ({ title, responses }, { locale }) => {
      const { t } = messages.resolve([locale]);
      return { subject: t.resultsReadyNamed({ title }), content: t.resultsReadyBody({ count: responses }) };
    },
  }),
};
