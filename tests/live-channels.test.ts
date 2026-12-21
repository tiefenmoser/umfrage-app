import { describe, expect, test } from "bun:test";
import type { LiveViewer } from "@k2b/cloud/events";
import type { RequestActor } from "@k2b/cloud/server";
import { viewerMayRead } from "../src/service/live-channels";
import { authorityOf, serviceActor, TODO_ID, userActor } from "./fixtures";

const OTHER_TODO = "5a7c9e1b-3d5f-4a6b-8c9d-0e1f2a3b4c5d";
const viewer = (actor: RequestActor): LiveViewer => {
  const authority = authorityOf(actor);
  return { id: "viewer", actor, accessSubject: authority.accessSubject, scopes: authority.scopes };
};
const bound = (scopes: string[], appId = "todos") =>
  serviceActor({ kind: "resource_bound", appId, resourceType: "todo", resourceId: TODO_ID }, scopes);

describe("live readers", () => {
  test("a session follows what its grant lets it read", () => {
    expect(viewerMayRead(viewer(userActor()), TODO_ID, "read")).toBeTrue();
    expect(viewerMayRead(viewer(userActor()), TODO_ID, "none")).toBeFalse();
  });

  test("a resource-bound key follows only its own todo of this app", () => {
    expect(viewerMayRead(viewer(bound(["read"])), TODO_ID, "admin")).toBeTrue();
    expect(viewerMayRead(viewer(bound(["read"])), OTHER_TODO, "admin")).toBeFalse();
    expect(viewerMayRead(viewer(bound(["read"], "notes")), TODO_ID, "admin")).toBeFalse();
  });

  test("a credential without a todos scope follows nothing, whatever its grant", () => {
    expect(viewerMayRead(viewer(bound([])), TODO_ID, "admin")).toBeFalse();
    expect(viewerMayRead(viewer(serviceActor({ kind: "agent" }, [])), TODO_ID, "admin")).toBeFalse();
  });

  test("an agent account follows any todo its own grants cover", () => {
    const agent = viewer(serviceActor({ kind: "agent" }, ["read"]));
    expect(viewerMayRead(agent, OTHER_TODO, "write")).toBeTrue();
    expect(viewerMayRead(agent, OTHER_TODO, "none")).toBeFalse();
  });
});
