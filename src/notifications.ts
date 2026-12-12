import { notification } from "@k2b/cloud";
import { z } from "zod";
import { messages } from "./i18n";

export const TODO_NOTIFICATIONS = {
  todoCompleted: notification({
    recipient: "user",
    label: "Todo completed",
    description: "Notifies a todo creator when another person completes it.",
    presentation: {
      baseLocale: "en",
      translations: { de: {
        label: "Aufgabe erledigt",
        description: "Benachrichtigt die erstellende Person, wenn jemand anderes eine Aufgabe erledigt.",
      } },
    },
    delivery: { recommended: ["browser", "email"] },
    data: z
      .object({
        todoId: z.string().uuid(),
        title: z.string().trim().min(1).max(160),
      })
      .strict(),
    render: ({ todoId, title }, { locale }) => ({
      title: messages.resolve([locale]).t.completedNamed({ title }),
      body: messages.resolve([locale]).t.notificationBody,
      targetHref: `/app/todos/${encodeURIComponent(todoId)}`,
    }),
    email: ({ title }, { locale }) => ({
      subject: messages.resolve([locale]).t.completedNamed({ title }),
      content: messages.resolve([locale]).t.notificationEmail,
    }),
  }),
};
