import { describe, expect, test, vi } from "vite-plus/test";
import type { Entity } from "@whaleshark/protocol";
import {
  agent,
  archivedEntity,
  connectedState,
  fakeServer,
  flush,
  liveSource,
  machine,
  onLocal,
  result,
  sessionEntity,
  type FakeServer,
} from "../test/server";
import { noArchived, type TimelineListener } from "./data";
import { appFailures } from "./project-actions";
import { createServerSource } from "./server-source";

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
      machines: [],
      projects: [{ machine: "forge-id", id: "p2", name: "Two", path: "/code/p2", trust: null }],
      sessions: [],
      settings: null,
      archivedCount: null,
      archived: noArchived,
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
    expect(subscriptions(fake)).toHaveLength(0);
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

  const counting = (name: string, archivedSessions: number): Entity => ({
    kind: "machine",
    id: name,
    seq: 1,
    data: { name, archivedSessions },
  });
  const count = (fake: FakeServer, method: string) =>
    fake.waiting().filter((waiting) => waiting === method).length;

  test("empties the Archived drawer and its count, and takes the new machine's", async () => {
    const { fake, source } = await liveSource({ entities: [counting("machine-1", 1)] });
    source.loadArchived();
    fake.replyTo(
      "sessions.archived",
      result({ epoch: "e1", sessions: [archivedEntity("s1", 1, 5)], next: null }),
    );
    await flush();
    expect(source.getState()).toMatchObject({ archivedCount: 1, archived: { loaded: true } });
    const listener = vi.fn();
    source.subscribe(listener);
    fake.setState(onForge(2));
    expect(listener).toHaveBeenCalledExactlyOnceWith({
      projects: [],
      sessions: [],
      removedProjects: [],
      removedSessions: ["s1"],
      archivedCount: null,
      archived: noArchived,
    });
    fake.subscribed(2, { epoch: "e9", seq: 1, reset: true, entities: [counting("forge", 1)] });
    await flush();
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ archivedCount: 1 }));
    expect(source.getState()).toMatchObject({
      sessions: [],
      archivedCount: 1,
      archived: noArchived,
    });
  });

  test("ends the old machine's unanswered requests as lost, and waits for none of them", async () => {
    const { fake, source } = await liveSource();
    const pin = source.pin("s1");
    source.loadArchived();
    await flush();
    expect(count(fake, "sessions.archived")).toBe(1);
    fake.setState(onForge(2));
    expect(await pin).toEqual({
      ok: false,
      failure: { message: appFailures.connection_lost },
    });
    fake.subscribed(2, { epoch: "e9", seq: 1, reset: true, entities: [machine("forge", 1)] });
    await flush();
    source.loadArchived();
    await flush();
    expect(count(fake, "sessions.archived")).toBe(2);
    fake.replyTo(
      "sessions.archived",
      result({ epoch: "e9", sessions: [archivedEntity("old", 1, 5)], next: null }),
    );
    await flush();
    expect(source.getState()).toMatchObject({ sessions: [], archived: { loading: true } });
  });

  test("asks the new machine for no session that was started on the old one", async () => {
    const { fake, source } = await liveSource();
    const start = source.startSession({
      project: "p1",
      agent: "fake",
      text: "Hello",
      mode: null,
      model: null,
      thinkingLevel: null,
    });
    fake.replyTo("sessions.start", result({ session: sessionEntity("s1", 2) }));
    await flush();
    fake.setState(onForge(2));
    expect(await start).toMatchObject({ outcome: "not-sent", session: "s1" });
    fake.subscribed(2, { epoch: "e9", seq: 1, reset: true, entities: [machine("forge", 1)] });
    await flush();
    expect(count(fake, "sessions.get")).toBe(0);
  });

  test("keeps no session of the old machine, not even one it was told to retain", async () => {
    const { fake, source } = await liveSource({ entities: [sessionEntity("s1", 1)] });
    source.retain(["s1"]);
    fake.setState(onForge(2));
    fake.subscribed(2, { epoch: "e9", seq: 1, reset: true, entities: [machine("forge", 1)] });
    await flush();
    expect(source.getState()?.sessions).toEqual([]);
    expect(count(fake, "sessions.get")).toBe(0);
  });

  test("sends the new machine no read mark of the old one", async () => {
    const { fake, source } = await liveSource({ entities: [sessionEntity("s1", 1)] });
    source.subscribeTimeline("s1", { item: vi.fn(), reload: vi.fn() });
    fake.replyTo(
      "timeline.subscribe",
      result({ epoch: "t1", seq: 7, reset: true, older: false, items: [] }),
    );
    await flush();
    void source.markSeen("s1");
    fake.emit({
      kind: "event",
      connection: 1,
      name: "timeline.changed",
      data: { session: "s1", epoch: "t1", previous: 7, seq: 8, items: [] },
    });
    void source.markSeen("s1");
    expect(count(fake, "sessions.markRead")).toBe(1);
    fake.setState(onForge(2));
    await flush();
    expect(count(fake, "sessions.markRead")).toBe(1);
  });

  test("names an agent by its id until the new machine has listed its agents", async () => {
    const { fake, source } = await liveSource({ entities: [sessionEntity("s1", 1)] });
    const name = () => source.getState()!.sessions[0]!.agentName;
    expect(name()).toBe("Fake agent");
    const listing = source.listAgents();
    fake.replyTo("agents.list", result({ agents: [], removed: { fake: "Pebble" } }));
    await listing;
    expect(name()).toBe("Pebble (removed)");
    fake.setState(onForge(2));
    fake.subscribed(2, {
      epoch: "e9",
      seq: 1,
      reset: true,
      entities: [machine("forge", 1), sessionEntity("s2", 1)],
    });
    await flush();
    expect(name()).toBe("fake");
    fake.replyTo("agents.list", result({ agents: [agent("fake", "Forge's agent")] }));
    await flush();
    expect(name()).toBe("Forge's agent");
  });

  test("leaves a closed source as it is", async () => {
    const { fake, source } = await liveSource({ entities: [sessionEntity("s1", 1)] });
    const listener = vi.fn();
    source.subscribe(listener);
    source.close();
    const requests = fake.requests.length;
    fake.setState(onForge(2));
    await flush();
    expect(listener).not.toHaveBeenCalled();
    expect(fake.requests).toHaveLength(requests);
    expect(source.getState()?.sessions).toHaveLength(1);
  });
});
