import { describe, expect, test } from "bun:test";
import { TrieRouter } from "hono/router/trie-router";
import { generateSpecs } from "hono-openapi";
import api from "../src/api";
import { PUBLIC_ROUTES } from "../src/config";

describe("public platform contracts", () => {
  test("publishes every mounted JSON route with response schemas", async () => {
    const spec = await generateSpecs(api);
    const methods = new Map([
      ["/widget/open", ["get"]],
      ["/", ["get", "post"]],
      ["/{id}", ["get", "patch", "delete"]],
      ["/{id}/definition", ["put"]],
      ["/{id}/publish", ["post"]],
      ["/{id}/close", ["post"]],
      ["/{id}/reopen", ["post"]],
      ["/{id}/link", ["get"]],
      ["/{id}/link/rotate", ["post"]],
      ["/{id}/results", ["get"]],
      ["/{id}/responses", ["get"]],
      ["/{id}/access", ["get", "post"]],
      ["/{id}/access/{accessId}", ["patch", "delete"]],
      ["/public/{token}", ["get"]],
      ["/public/{token}/responses", ["post"]],
      ["/public/{token}/responses/mine", ["put"]],
    ]);
    for (const [path, expectedMethods] of methods) {
      const pathItem = spec.paths?.[path] as Record<string, { responses?: Record<string, unknown> }> | undefined;
      expect(pathItem, path).toBeDefined();
      for (const method of expectedMethods) {
        const operation = pathItem?.[method];
        expect(operation?.responses, `${method} ${path}`).toBeDefined();
        expect(JSON.stringify(operation?.responses)).toContain("application/json");
      }
    }
  });

  test("the export is documented as a JSON download", async () => {
    const spec = await generateSpecs(api);
    const operation = (spec.paths?.["/{id}/export"] as Record<string, { responses?: Record<string, unknown> }> | undefined)?.get;
    expect(operation?.responses?.["200"]).toBeDefined();
  });

  test("only the share-link surfaces are public", () => {
    // Cloud's app-access gate matches full request paths with Hono's TrieRouter
    // (`appPublicRouteMatcher`); everything else needs a signed-in, non-guest account.
    const router = new TrieRouter<boolean>();
    for (const path of PUBLIC_ROUTES) router.add("ALL", path, true);
    const isPublic = (path: string) => router.match("ALL", path)[0].length > 0;
    const token = "A".repeat(43);
    expect(isPublic(`/share/forms/${token}`)).toBe(true);
    expect(isPublic(`/share/forms/${token}/more`)).toBe(false);
    expect(isPublic(`/api/forms/public/${token}`)).toBe(true);
    expect(isPublic(`/api/forms/public/${token}/responses`)).toBe(true);
    expect(isPublic(`/api/forms/public/${token}/responses/mine`)).toBe(true);
    expect(isPublic("/app/forms")).toBe(false);
    expect(isPublic(`/app/forms/f/${token}`)).toBe(false);
    expect(isPublic("/api/forms/public")).toBe(false);
    expect(isPublic("/app/forms/4f752f48-332f-4c72-89de-e843e0459afb")).toBe(false);
    expect(isPublic("/app/forms/4f752f48-332f-4c72-89de-e843e0459afb/results")).toBe(false);
    expect(isPublic("/api/forms/4f752f48-332f-4c72-89de-e843e0459afb/export")).toBe(false);
  });
});
