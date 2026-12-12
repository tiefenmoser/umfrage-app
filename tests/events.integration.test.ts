import { expect, test } from "bun:test";
import { connect } from "@nats-io/transport-node";
import { jetstreamManager } from "@nats-io/jetstream";
import { createSync } from "@k2b/sync";
import { createTodoEventTopic } from "../src/service/events";

test.skipIf(!process.env.TEST_NATS_SERVERS)("NATS snapshot race, resume, cursor recovery and abort", async () => {
  const connection = await connect({ servers: process.env.TEST_NATS_SERVERS!.split(","), ignoreClusterUpdates: true });
  const namespace = `starter-test-${crypto.randomUUID()}`;
  const sync = createSync({ connection, namespace, application: "todos", defaults: { replicas: 3 } });
  const topic = createTodoEventTopic(sync);
  const abort = new AbortController();
  let names: string[] = [];
  try {
    await sync.ready();
    names = (await sync.resources()).filter((entry) => entry.namespace === namespace).flatMap((entry) => entry.natsNames);
    const beforeSnapshot = await topic.head();
    expect(beforeSnapshot.startsWith("s6t.")).toBeTrue();
    const writtenDuringSnapshot = await topic.publish({ data: { type: "todos.changed", at: new Date().toISOString() } });
    const iterator = topic.hub().subscribe({ after: beforeSnapshot, signal: abort.signal })[Symbol.asyncIterator]();
    const replayed = await iterator.next();
    expect(replayed.value?.cursor).toBe(writtenDuringSnapshot.cursor);
    await iterator.return?.();

    const writtenOffline = await topic.publish({ data: { type: "todos.changed", at: new Date().toISOString() } });
    const resumed = topic.hub().subscribe({ after: writtenDuringSnapshot.cursor, signal: abort.signal })[Symbol.asyncIterator]();
    expect((await resumed.next()).value?.cursor).toBe(writtenOffline.cursor);
    const pending = resumed.next();
    abort.abort();
    expect((await pending).done).toBeTrue();

    const legacy = topic.hub().subscribe({ after: "0-0", signal: AbortSignal.timeout(2000) })[Symbol.asyncIterator]();
    await expect(legacy.next()).rejects.toMatchObject({ name: "CursorMismatchError" });

    // Topic resources report their primary stream followed by their DLQ.
    expect(names).toHaveLength(2);
    const stream = names[0];
    if (!stream) throw new Error("Test topic did not report its stream");
    const manager = await jetstreamManager(connection);
    await manager.streams.purge(stream);
    await topic.publish({ data: { type: "todos.changed", at: new Date().toISOString() } });
    const expired = topic.hub().subscribe({ after: beforeSnapshot, signal: AbortSignal.timeout(2000) })[Symbol.asyncIterator]();
    await expect(expired.next()).rejects.toMatchObject({ name: "RetentionGapError" });
  } finally {
    abort.abort();
    await sync.drain();
    // Delete only streams reported by this test's unique namespace.
    const manager = await jetstreamManager(connection);
    for (const name of names) await manager.streams.delete(name);
    await connection.drain();
  }
}, 15000);
