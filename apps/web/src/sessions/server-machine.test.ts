import { describe, expect, test, vi } from "vite-plus/test";
import type { Entity } from "@whaleshark/protocol";
import { connectedState, fakeServer, machine, onLocal, type FakeServer } from "../test/server";
import type { TimelineListener } from "./data";
import { createServerSource } from "./server-source";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const project = (id: string, name: string, seq: number): Entity =>
  ({ kind: "project", id, seq, data: { name, path: `/code/${id}` } }) as Entity;

const session = (id: string, seq: number, data: object = {}): Entity =>
  ({
    kind: "session",
    id,
    seq,
    data: {
      project: "p1",
      agent: "fake",
      title: "",
      state: "idle",
      created: 1,
      lastActivity: 1,
      ...data,
    },
  }) as Entity;

const settings = (seq: number): Entity =>
  ({
    kind: "settings",
    id: "machine",
    seq,
    data: { defaultPermissionMode: "full-access", defaultProjectTrust: "ask" },
  }) as Entity;

const onForge = (connection: number) => connectedState(connection, "0.0.0", [], "forge-id");

/** A source connected to this computer, with what the directory gave it. */
async function onThisComputer(entities: Entity[]) {
  const fake = fakeServer(connectedState(1));
  const source = createServerSource(fake.server);
  await flush();
  fake.subscribed(1, {
    epoch: "e1",
    seq: 5,
    reset: true,
    entities: [machine("this", 1), ...entities],
  });
  await flush();
  return { fake, source };
}

const subscriptions = (fake: FakeServer) =>
  fake.requests.filter((request) => request.method === "directory.subscribe");

describe("a change of machine", () => {
  test("starts the source over, as after a reload, and reports everything removed", async () => {
    const { fake, source } = await onThisComputer([
      project("p1", "One", 2),
      session("s1", 3),
      settings(4),
    ]);
    expect(source.cursor).toEqual({ epoch: "e1", seq: 5 });
    const listener = vi.fn();
    source.subscribe(listener);
    // The new machine's first connection has the same number as the old one's.
    fake.setState(onForge(1));
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith({
      projects: [],
      sessions: [],
      settings: null,
      removedProjects: ["p1"],
      removedSessions: ["s1"],
    });
    expect(source.getState()).toBeUndefined();
    expect(source.cursor).toBeUndefined();
    expect(source.getConnection()).toMatchObject({ machine: null, live: false });
    expect(subscriptions(fake)).toHaveLength(1);
    expect(subscriptions(fake)[0]).toMatchObject({ method: "directory.subscribe", params: {} });
  });

  test("holds only what the new machine gives", async () => {
    const { fake, source } = await onThisComputer([project("p1", "One", 2), session("s1", 3)]);
    fake.setState(onForge(1));
    fake.subscribed(1, {
      epoch: "e9",
      seq: 1,
      reset: false,
      entities: [machine("forge", 1), project("p2", "Two", 1)],
    });
    await flush();
    expect(source.getState()).toEqual({
      projects: [{ id: "p2", name: "Two", path: "/code/p2", trust: null }],
      sessions: [],
      settings: null,
    });
    expect(source.getConnection()).toMatchObject({ machine: "forge", live: true });
    expect(source.cursor).toEqual({ epoch: "e9", seq: 1 });
  });

  test("shows the new machine's state while it has no data", async () => {
    const { fake, source } = await onThisComputer([session("s1", 3)]);
    const needsPerson = {
      state: "needs-person",
      reason: "auth",
      message: "Permission denied",
      socket: "ssh://forge",
      machine: "forge-id",
    } as const;
    fake.setState(needsPerson);
    expect(source.getState()).toBeUndefined();
    expect(source.getConnection()).toMatchObject({ source: "server", state: needsPerson });
    expect(fake.requests).toHaveLength(0);
  });

  test("ignores the reply to a subscription made for the old machine", async () => {
    const fake = fakeServer(connectedState(1));
    const source = createServerSource(fake.server);
    await flush();
    fake.setState(onForge(1));
    expect(subscriptions(fake)).toHaveLength(2);
    fake.subscribed(1, {
      epoch: "old",
      seq: 1,
      reset: true,
      entities: [machine("this", 1), project("p1", "Old", 1)],
    });
    await flush();
    expect(source.getState()).toBeUndefined();
    expect(source.cursor).toBeUndefined();
  });

  test("subscribes to an open timeline afresh, with no cursor", async () => {
    const { fake, source } = await onThisComputer([session("s1", 2)]);
    const listener: TimelineListener = { item: vi.fn(), reload: vi.fn() };
    source.subscribeTimeline("s1", listener);
    fake.replyTo("timeline.subscribe", {
      outcome: "result",
      connection: 1,
      result: { epoch: "t1", seq: 7, reset: true, older: false, items: [] },
    });
    await flush();
    fake.setState(onForge(1));
    const [request] = fake.requests.filter(({ method }) => method === "timeline.subscribe");
    expect(request).toMatchObject({ method: "timeline.subscribe", params: { session: "s1" } });
    expect(request!.params).not.toHaveProperty("cursor");
  });

  test("forgets the details of a request", async () => {
    const entities = [
      session("s1", 2, {
        state: "needs-you",
        request: { id: "r1", kind: "approval", at: 1, seq: 4 },
      }),
    ];
    const { fake, source } = await onThisComputer(entities);
    void source.requestDetails("s1", "r1");
    expect(fake.waiting().filter((method) => method === "timeline.fetch")).toHaveLength(1);
    fake.setState(onForge(1));
    fake.subscribed(1, { epoch: "e2", seq: 1, reset: false, entities });
    await flush();
    void source.requestDetails("s1", "r1");
    expect(fake.waiting().filter((method) => method === "timeline.fetch")).toHaveLength(2);
  });

  test("is not made by a state of the same machine, whose connection numbers only move on", async () => {
    const { fake, source } = await onThisComputer([session("s1", 3)]);
    const listener = vi.fn();
    source.subscribe(listener);
    fake.setState({ state: "not-running", connectedBefore: true, ...onLocal });
    fake.setState(connectedState(2));
    expect(listener).not.toHaveBeenCalled();
    expect(source.getState()?.sessions).toHaveLength(1);
    expect(subscriptions(fake)[0]).toMatchObject({
      params: { cursor: { epoch: "e1", seq: 5 } },
    });
  });

  test("reports nothing when the source holds no data yet", async () => {
    const fake = fakeServer(connectedState(1));
    const source = createServerSource(fake.server);
    await flush();
    const listener = vi.fn();
    source.subscribe(listener);
    fake.setState(onForge(1));
    expect(listener).not.toHaveBeenCalled();
  });
});
