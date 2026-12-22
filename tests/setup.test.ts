import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setup } from "../scripts/setup";
import manifest from "../package.json";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true });
});
const fixture = async () => {
  const directory = await mkdtemp(join(tmpdir(), "forms-setup-test-"));
  directories.push(directory);
  await writeFile(join(directory, ".env.example"), "SETUP_TEST_VALUE=example\n");
  return directory;
};

test("setup creates a private local configuration and never overwrites it", async () => {
  const directory = await fixture();
  expect(await setup(directory)).toBeTrue();
  expect(await readFile(join(directory, ".env.local"), "utf8")).toBe("SETUP_TEST_VALUE=example\n");
  if (process.platform !== "win32") expect((await stat(join(directory, ".env.local"))).mode & 0o777).toBe(0o600);
  await writeFile(join(directory, ".env.local"), "SETUP_TEST_VALUE=custom\n");
  expect(await setup(directory)).toBeFalse();
  expect(await readFile(join(directory, ".env.local"), "utf8")).toBe("SETUP_TEST_VALUE=custom\n");
});

test("concurrent setup calls create the file only once", async () => {
  const directory = await fixture();
  expect((await Promise.all([setup(directory), setup(directory)])).sort()).toEqual([false, true]);
});

test("start runs the bundle from dist with the root local configuration", async () => {
  const directory = await fixture();
  await setup(directory);
  await mkdir(join(directory, "dist"));
  await writeFile(join(directory, "package.json"), JSON.stringify({ scripts: { start: manifest.scripts.start } }));
  await writeFile(join(directory, "dist/server.js"), 'console.log(JSON.stringify({ cwd: process.cwd(), configured: process.env.SETUP_TEST_VALUE === "example" }));');
  const processHandle = Bun.spawn([process.execPath, "run", "start"], { cwd: directory, stdout: "pipe", stderr: "pipe" });
  const output = await new Response(processHandle.stdout).text();
  expect(await processHandle.exited).toBe(0);
  expect(JSON.parse(output)).toEqual({ cwd: await realpath(join(directory, "dist")), configured: true });
});
