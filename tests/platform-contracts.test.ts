import { describe, expect, test } from "bun:test";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { generateSpecs } from "hono-openapi";
import api from "../src/api";
import { toTodoData, todosCapabilities } from "../src/capabilities";
import { TodoSchema, type VisibleTodo } from "../src/contracts";
import { todosHelp } from "../src/help";

const todo: VisibleTodo = {
  id: "4f752f48-332f-4c72-89de-e843e0459afb",
  title: "Review starter",
  completed: false,
  createdBy: "11111111-1111-4111-8111-111111111111",
  createdAt: "2026-08-21T15:00:00.000Z",
  updatedAt: "2026-08-21T15:30:00.000Z",
  permission: "admin",
};

describe("public platform contracts", () => {
  test("publishes every mounted JSON route with response schemas", async () => {
    const spec = await generateSpecs(api);
    const methods = new Map([
      ["/widget/open", ["get"]],
      ["/", ["get", "post"]],
      ["/{id}", ["get", "patch"]],
      ["/{id}/completed", ["patch"]],
      ["/{id}/access", ["get", "post"]],
      ["/{id}/access/{accessId}", ["patch", "delete"]],
    ]);
    for (const [path, expectedMethods] of methods) {
      const pathItem = spec.paths?.[path] as Record<string, { responses?: Record<string, unknown> }> | undefined;
      expect(pathItem).toBeDefined();
      for (const method of expectedMethods) {
        const operation = pathItem?.[method];
        expect(operation?.responses).toBeDefined();
        expect(JSON.stringify(operation?.responses)).toContain("application/json");
      }
    }
  });

  test("compiles capabilities and projects the strict canonical reader shape", () => {
    const manifest = compileCapabilityManifest("todos", todosCapabilities);
    expect(manifest.queries.map((entry) => entry.localId).sort()).toEqual(["todo.read", "todo.search"]);
    expect(manifest.actions.map((entry) => entry.localId)).toEqual(["todo.set-completed"]);
    const projected = toTodoData(todo);
    expect(projected).not.toHaveProperty("permission");
    expect(TodoSchema.parse(projected)).toEqual(projected);
    expect(todosCapabilities.actions["todo.set-completed"].input.safeParse({ id: todo.id, completed: true }).success).toBeFalse();
  });

  test("renders Help heading metadata as icons rather than visible source", () => {
    const document = todosHelp.documents[0];
    expect(document?.html).not.toContain("{icon=");
    expect(document?.html).toContain('data-help-icon="ti ti-plus"');
    expect(document?.html).toContain('data-help-icon="ti ti-users"');
    expect(document?.html).toContain('data-help-icon="ti ti-circle-check"');
  });
});
