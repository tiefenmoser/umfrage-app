import { defineHelp } from "@k2b/cloud/server";
import start from "./en/todos-start.help.md" with { type: "text" };
import startDe from "./de/todos-start.help.md" with { type: "text" };

export const todosHelp = defineHelp({ baseLocale: "en", documents: { en: [start], de: [startDe] } });
