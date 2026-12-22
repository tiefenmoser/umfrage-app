import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function setup(directory: string): Promise<boolean> {
  const example = await readFile(join(directory, ".env.example"));
  try {
    await writeFile(join(directory, ".env.local"), example, { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
    throw error;
  }
}

if (import.meta.main) {
  console.log(await setup(process.cwd()) ? "Created .env.local." : "Kept existing .env.local unchanged.");
  console.log("Set DATABASE_URL, REDIS_URL and APP_SECRET for your existing Cloud development stack.");
  console.log("Check NATS_SERVERS, SYNC_NAMESPACE and the gateway-reachable FORMS_BASE_URL.");
  console.log("Then run: bun run dev");
  console.log("Open http://localhost:3000/app/forms through your Cloud gateway.");
}
