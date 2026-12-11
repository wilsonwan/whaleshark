import { describe, expect, test, vi } from "vite-plus/test";
import type { Entity } from "@whaleshark/protocol";
import { connectedState, fakeServer, machine, socket } from "../test/server";
import { chooseSource } from "./choose";
import { createMockSource } from "./mock";
import { appFailures, nameRule, pathRule } from "./project-actions";
import { createServerSource, subscribeRetryMs } from "./server-source";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A source on a fake server part that is connected as connection 1. */
async function connected() {
  const fake = fakeServer(connectedState(1));
  const source = createServerSource(fake.server);
  await flush();
  return { fake, source };
}

function machineName(source: ReturnType<typeof createServerSource>) {
  const status = source.getConnection();
  return status.source === "server" ? status.machine : undefined;
}

describe("subscribing", () => {
  test("reads the state, subscribes with no cursor, and reports an empty directory once it replies", async () => {
    const { fake, source } = await connected();
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]).toMatchObject({ method: "directory.subscribe", params: {} });
    expect(source.getState()).toBeUndefined();
    const listener = vi.fn();
    source.subscribe(listener);
    fake.subscribed(1, { epoch: "e1", seq: 3, reset: true, entities: [machine("forge", 1)] });
    await flush();
    expect(source.getState()).toEqual({ projects: [], sessions: [] });
    expect(listener).toHaveBeenCalledOnce();
    expect(source.cursor).toEqual({ epoch: "e1", seq: 3 });
    expect(source.getConnection()).toMatchObject({
      source: "server",
      machine: "forge",
      live: true,
      tooOld: false,
    });
  });

  test("a reset replaces what the source holds", async () => {
    const { fake, source } = await connected();
    fake.subscribed(1, { epoch: "e1", seq: 1, reset: true, entities: [machine("old", 1, "a")] });
    await flush();
    fake.setState({ state: "not-running", connectedBefore: true, socket });
    fake.setState(connectedState(2));
    expect(fake.requests[0]).toMatchObject({ params: { cursor: { epoch: "e1", seq: 1 } } });
    fake.subscribed(2, { epoch: "e2", seq: 1, reset: true, entities: [machine("new", 1, "b")] });
    await flush();
    expect(machineName(source)).toBe("new");
    expect(source.cursor).toEqual({ epoch: "e2", seq: 1 });
  });

  test("a catch-up applies the entities it carries", async () => {
    const { fake, source } = await connected();
    fake.subscribed(1, { epoch: "e1", seq: 1, reset: true, entities: [machine("old", 1)] });
    await flush();
    fake.setState(connectedState(2));
    fake.subscribed(2, { epoch: "e1", seq: 4, reset: false, entities: [machine("renamed", 4)] });
    await flush();
    expect(machineName(source)).toBe("renamed");
    expect(source.cursor).toEqual({ epoch: "e1", seq: 4 });
  });

  test("an unknown kind is ignored", async () => {
    const { fake, source } = await connected();
    // The protocol's schemas leave out an unknown kind before the source sees it; the source
    // keeps only machines and projects in any case.
    fake.subscribed(1, {
      epoch: "e1",
      seq: 2,
      reset: true,
      entities: [machine("forge", 1), { kind: "worktree", id: "w", seq: 2, data: {} } as never],
    });
    await flush();
    expect(machineName(source)).toBe("forge");
    expect(source.getState()).toEqual({ projects: [], sessions: [] });
  });

  test("unknown_method means the server is too old, and the call is not repeated on that connection", async () => {
    const { fake, source } = await connected();
    fake.reply({ outcome: "error", code: "unknown_method", message: "No such method" });
    await flush();
    expect(source.getConnection()).toMatchObject({ tooOld: true, live: false });
    expect(source.getState()).toBeUndefined();
    fake.changed(1, "e1", 0, 1);
    await flush();
    expect(fake.requests).toHaveLength(0);
    // A new connection asks again.
    fake.setState(connectedState(2));
    expect(fake.requests).toHaveLength(1);
    expect(source.getConnection()).toMatchObject({ tooOld: false });
  });

  test("a subscription cut by a lost connection is made again on the next connection", async () => {
    const { fake, source } = await connected();
    fake.reply({ outcome: "failure", reason: "connection_lost" });
    await flush();
    expect(fake.requests).toHaveLength(0);
    fake.setState(connectedState(2));
    expect(fake.requests).toHaveLength(1);
    expect(source.getState()).toBeUndefined();
  });

  test("a subscription that times out is made again after a wait", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeServer(connectedState(1));
      createServerSource(fake.server);
      await vi.advanceTimersByTimeAsync(0);
      fake.reply({ outcome: "failure", reason: "timeout" });
      await vi.advanceTimersByTimeAsync(subscribeRetryMs - 1);
      expect(fake.requests).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(fake.requests).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("events", () => {
  async function subscribedAt(seq: number) {
    const context = await connected();
    context.fake.subscribed(1, { epoch: "e1", seq, reset: true, entities: [machine("a", seq)] });
    await flush();
    return context;
  }

  test("an event that follows on applies, and the source then holds its seq", async () => {
    const { fake, source } = await subscribedAt(2);
    fake.changed(1, "e1", 2, 3, [machine("b", 3)]);
    expect(machineName(source)).toBe("b");
    expect(source.cursor).toEqual({ epoch: "e1", seq: 3 });
    expect(fake.requests).toHaveLength(0);
  });

  test("an event at or below the source's seq is ignored", async () => {
    const { fake, source } = await subscribedAt(5);
    fake.changed(1, "e1", 4, 5, [machine("stale", 5)]);
    fake.changed(1, "e1", 2, 3, [machine("older", 3)]);
    expect(machineName(source)).toBe("a");
    expect(source.cursor).toEqual({ epoch: "e1", seq: 5 });
    expect(fake.requests).toHaveLength(0);
  });

  test("a gap subscribes again with the cursor", async () => {
    const { fake, source } = await subscribedAt(2);
    fake.changed(1, "e1", 3, 4, [machine("far", 4)]);
    expect(machineName(source)).toBe("a");
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]!.params).toEqual({ cursor: { epoch: "e1", seq: 2 } });
  });

  test("an event of another epoch subscribes again", async () => {
    const { fake } = await subscribedAt(2);
    fake.changed(1, "e2", 2, 3);
    expect(fake.requests).toHaveLength(1);
  });

  test("a malformed event is a failure: the source subscribes again", async () => {
    const { fake, source } = await subscribedAt(2);
    fake.emit({ kind: "invalid" });
    expect(fake.requests).toHaveLength(1);
    expect(source.cursor).toEqual({ epoch: "e1", seq: 2 });
  });

  test("an event for an earlier connection is ignored", async () => {
    const { fake, source } = await subscribedAt(2);
    fake.setState(connectedState(2));
    fake.subscribed(2, { epoch: "e1", seq: 2, reset: false, entities: [] });
    await flush();
    fake.changed(1, "e1", 2, 3, [machine("from 1", 3)]);
    fake.changed(1, "e1", 9, 10);
    expect(machineName(source)).toBe("a");
    expect(fake.requests).toHaveLength(0);
  });

  test("events that arrive before the reply are held, then judged", async () => {
    const { fake, source } = await connected();
    fake.changed(1, "e1", 1, 2, [machine("b", 2)]);
    fake.changed(1, "e1", 2, 3, [machine("c", 3)]);
    fake.changed(1, "e1", 3, 4, [machine("d", 4)]);
    fake.subscribed(1, { epoch: "e1", seq: 2, reset: true, entities: [machine("b", 2)] });
    await flush();
    // The first is already in the reply, the others follow on.
    expect(machineName(source)).toBe("d");
    expect(source.cursor).toEqual({ epoch: "e1", seq: 4 });
    expect(fake.requests).toHaveLength(0);
  });

  test("a held event that shows a gap subscribes again", async () => {
    const { fake } = await connected();
    fake.changed(1, "e1", 5, 6);
    fake.subscribed(1, { epoch: "e1", seq: 2, reset: true, entities: [] });
    await flush();
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]!.params).toEqual({ cursor: { epoch: "e1", seq: 2 } });
  });
});

describe("the connection", () => {
  test("a lost connection keeps the data and the cursor, and marks it not live", async () => {
    const { fake, source } = await connected();
    fake.subscribed(1, { epoch: "e1", seq: 2, reset: true, entities: [machine("forge", 2)] });
    await flush();
    fake.setState({ state: "not-running", connectedBefore: true, socket });
    expect(source.getState()).toEqual({ projects: [], sessions: [] });
    expect(source.cursor).toEqual({ epoch: "e1", seq: 2 });
    expect(source.getConnection()).toMatchObject({ machine: "forge", live: false });
    fake.setState(connectedState(2));
    expect(source.getConnection()).toMatchObject({ live: false });
    fake.subscribed(2, { epoch: "e1", seq: 2, reset: false, entities: [] });
    await flush();
    expect(source.getConnection()).toMatchObject({ live: true });
  });

  test("a state change reported while the first read is on its way wins", async () => {
    const fake = fakeServer({ state: "not-running", connectedBefore: false, socket });
    const source = createServerSource(fake.server);
    fake.setState(connectedState(1));
    await flush();
    expect(source.getConnection()).toMatchObject({ state: { state: "connected" } });
  });

  test("try again asks the server part to retry", () => {
    const fake = fakeServer();
    createServerSource(fake.server).retryConnection();
    expect(fake.retry).toHaveBeenCalledOnce();
  });
});

function projectEntity(id: string, name: string, seq: number, extra: object = {}): Entity {
  return { kind: "project", id, seq, data: { name, path: `/code/${id}`, ...extra } } as Entity;
}

describe("projects", () => {
  test("a project in a reset becomes a project, and the first state reports it", async () => {
    const { fake, source } = await connected();
    const listener = vi.fn();
    source.subscribe(listener);
    fake.subscribed(1, {
      epoch: "e1",
      seq: 2,
      reset: true,
      entities: [machine("forge", 1), projectEntity("p1", "One", 2)],
    });
    await flush();
    expect(source.getState()).toEqual({
      projects: [{ id: "p1", name: "One", path: "/code/p1" }],
      sessions: [],
    });
    expect(listener).toHaveBeenCalledWith({
      projects: [{ id: "p1", name: "One", path: "/code/p1" }],
      sessions: [],
      removedProjects: [],
      removedSessions: [],
    });
  });

  test("a catch-up and an event add projects, and a rename event changes one as a whole", async () => {
    const { fake, source } = await connected();
    fake.subscribed(1, { epoch: "e1", seq: 1, reset: true, entities: [machine("forge", 1)] });
    await flush();
    fake.setState(connectedState(2));
    fake.subscribed(2, {
      epoch: "e1",
      seq: 2,
      reset: false,
      entities: [projectEntity("p1", "One", 2)],
    });
    await flush();
    expect(source.getState()?.projects).toEqual([{ id: "p1", name: "One", path: "/code/p1" }]);
    const listener = vi.fn();
    source.subscribe(listener);
    fake.changed(2, "e1", 2, 3, [projectEntity("p2", "Two", 3)]);
    expect(source.getState()?.projects.map((project) => project.id)).toEqual(["p1", "p2"]);
    fake.changed(2, "e1", 3, 4, [projectEntity("p1", "Renamed", 4)]);
    expect(source.getState()?.projects).toEqual([
      { id: "p1", name: "Renamed", path: "/code/p1" },
      { id: "p2", name: "Two", path: "/code/p2" },
    ]);
    expect(listener).toHaveBeenLastCalledWith({
      projects: [{ id: "p1", name: "Renamed", path: "/code/p1" }],
      sessions: [],
      removedProjects: [],
      removedSessions: [],
    });
    // A machine's change alone changes no project, and reports nothing.
    listener.mockClear();
    fake.changed(2, "e1", 4, 5, [machine("other", 5)]);
    expect(listener).not.toHaveBeenCalled();
  });

  test("fields of a project's data that the source does not know are ignored", async () => {
    const { fake, source } = await connected();
    fake.subscribed(1, {
      epoch: "e1",
      seq: 1,
      reset: true,
      entities: [projectEntity("p1", "One", 1, { icon: "whale", trust: "full" })],
    });
    await flush();
    expect(source.getState()?.projects).toEqual([{ id: "p1", name: "One", path: "/code/p1" }]);
  });

  test("a reset that leaves out a project removes it", async () => {
    const { fake, source } = await connected();
    fake.subscribed(1, {
      epoch: "e1",
      seq: 2,
      reset: true,
      entities: [projectEntity("p1", "One", 1), projectEntity("p2", "Two", 2)],
    });
    await flush();
    const listener = vi.fn();
    source.subscribe(listener);
    fake.setState(connectedState(2));
    fake.subscribed(2, {
      epoch: "e2",
      seq: 1,
      reset: true,
      entities: [projectEntity("p2", "Two", 1)],
    });
    await flush();
    expect(source.getState()?.projects).toEqual([{ id: "p2", name: "Two", path: "/code/p2" }]);
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ removedProjects: ["p1"] }));
  });
});

describe("project actions", () => {
  const listingResult = {
    path: "/home/u",
    parent: "/home",
    home: "/home/u",
    entries: [{ name: "a", git: true, link: false, readable: true }],
    truncated: false,
  };

  test("listing a folder sends folders.list, with or without a path", async () => {
    const { fake, source } = await connected();
    fake.requests.length = 0;
    const home = source.listFolder({ hidden: false });
    expect(fake.requests[0]).toMatchObject({ method: "folders.list", params: { hidden: false } });
    expect(fake.requests[0]?.params).not.toHaveProperty("path");
    fake.reply({ outcome: "result", connection: 1, result: listingResult });
    expect(await home).toEqual({ ok: true, value: listingResult });
    void source.listFolder({ path: "~/code", hidden: true });
    expect(fake.requests[0]).toMatchObject({
      method: "folders.list",
      params: { path: "~/code", hidden: true },
    });
  });

  test("adding a project sends projects.add, and gives the new project", async () => {
    const { fake, source } = await connected();
    fake.requests.length = 0;
    const added = source.addProject("~/code/a");
    expect(fake.requests[0]).toMatchObject({
      method: "projects.add",
      params: { path: "~/code/a" },
    });
    fake.reply({
      outcome: "result",
      connection: 1,
      result: { project: { id: "p1", name: "a", path: "/home/u/code/a" } },
    });
    expect(await added).toEqual({
      ok: true,
      value: { id: "p1", name: "a", path: "/home/u/code/a" },
    });
    // The source's projects change only through the directory.
    expect(source.getState()).toBeUndefined();
  });

  test("renaming a project sends projects.rename with the trimmed name", async () => {
    const { fake, source } = await connected();
    fake.requests.length = 0;
    const renamed = source.renameProject("p1", "  New  ");
    expect(fake.requests[0]).toMatchObject({
      method: "projects.rename",
      params: { id: "p1", name: "New" },
    });
    fake.reply({
      outcome: "result",
      connection: 1,
      result: { project: { id: "p1", name: "New", path: "/code/p1" } },
    });
    expect(await renamed).toEqual({ ok: true, value: undefined });
  });

  test("a server error becomes a failure with the server's message and code", async () => {
    const { fake, source } = await connected();
    fake.requests.length = 0;
    const added = source.addProject("/code/a");
    fake.reply({
      outcome: "error",
      code: "already_added",
      message: "/code/a is already the project a",
    });
    expect(await added).toEqual({
      ok: false,
      failure: { code: "already_added", message: "/code/a is already the project a" },
    });
  });

  test.each(["not_connected", "connection_lost", "timeout", "invalid"] as const)(
    "a %s failure becomes a failure with the app's own message",
    async (reason) => {
      const { fake, source } = await connected();
      fake.requests.length = 0;
      const listed = source.listFolder({ hidden: false });
      fake.reply({ outcome: "failure", reason });
      expect(await listed).toEqual({ ok: false, failure: { message: appFailures[reason] } });
    },
  );

  test("the not-connected message says the app is not connected to the server", () => {
    expect(appFailures.not_connected).toMatch(/not connected to the server/);
  });

  test("a path or a name the server would refuse fails with no request", async () => {
    const { fake, source } = await connected();
    fake.requests.length = 0;
    expect(await source.listFolder({ path: "code", hidden: false })).toEqual({
      ok: false,
      failure: { code: "invalid_params", message: pathRule },
    });
    expect(await source.addProject("")).toMatchObject({
      ok: false,
      failure: { message: pathRule },
    });
    expect(await source.renameProject("p1", "   ")).toEqual({
      ok: false,
      failure: { code: "invalid_params", message: nameRule },
    });
    expect(fake.requests).toHaveLength(0);
  });
});

describe("agents and starting a session", () => {
  const listed = {
    agents: [
      { id: "claudecode", name: "Claude Code", state: "ready", version: "2.1.0", message: null },
      {
        id: "other",
        name: "Other",
        state: "signed-out",
        version: null,
        message: "Sign in, then try again.",
      },
      { id: "future", name: "Future", state: "a-state-from-later", version: "9", message: "Hm." },
    ],
  };
  const created = (id = "s1") => ({
    session: {
      id,
      data: {
        project: "p1",
        agent: "claudecode",
        title: "",
        state: "idle" as const,
        created: 1,
        lastActivity: 1,
      },
    },
  });
  const request = { project: "p1", agent: "claudecode", text: "Hello" };

  test("listing agents sends agents.list and maps every field, an unknown state to unknown", async () => {
    const { fake, source } = await connected();
    fake.requests.length = 0;
    const agents = source.listAgents();
    expect(fake.requests[0]).toMatchObject({ method: "agents.list", params: {} });
    fake.reply({ outcome: "result", connection: 1, result: listed as never });
    expect(await agents).toEqual({
      ok: true,
      value: [
        { id: "claudecode", name: "Claude Code", state: "ready", version: "2.1.0", message: null },
        {
          id: "other",
          name: "Other",
          state: "signed-out",
          version: null,
          message: "Sign in, then try again.",
        },
        { id: "future", name: "Future", state: "unknown", version: "9", message: "Hm." },
      ],
    });
  });

  test("starting sends sessions.start, then sessions.send with the session it got", async () => {
    const { fake, source } = await connected();
    fake.requests.length = 0;
    const started = source.startSession(request);
    expect(fake.waiting()).toEqual(["sessions.start"]);
    expect(fake.requests[0]!.params).toEqual({ project: "p1", agent: "claudecode" });
    fake.reply({ outcome: "result", connection: 1, result: created("s9") });
    await flush();
    expect(fake.waiting()).toEqual(["sessions.send"]);
    expect(fake.requests[0]!.params).toEqual({ session: "s9", text: "Hello" });
    fake.reply({ outcome: "result", connection: 1, result: {} });
    expect(await started).toEqual({ outcome: "started", session: "s9" });
    expect(source.getState()).toBeUndefined();
  });

  test("a failed start reports no session and sends nothing", async () => {
    const { fake, source } = await connected();
    fake.requests.length = 0;
    const started = source.startSession(request);
    fake.reply({
      outcome: "error",
      code: "agent_unavailable",
      message: "Claude Code is not installed.",
    });
    expect(await started).toEqual({
      outcome: "not-started",
      failure: { code: "agent_unavailable", message: "Claude Code is not installed." },
    });
    expect(fake.waiting()).toEqual([]);
  });

  test("a failed send reports the session it created", async () => {
    const { fake, source } = await connected();
    fake.requests.length = 0;
    const started = source.startSession(request);
    fake.reply({ outcome: "result", connection: 1, result: created("s2") });
    await flush();
    fake.reply({ outcome: "failure", reason: "connection_lost" });
    expect(await started).toEqual({
      outcome: "not-sent",
      session: "s2",
      failure: { message: appFailures.connection_lost },
    });
  });

  test.each(["not_connected", "connection_lost", "timeout", "invalid"] as const)(
    "a %s failure of the start or the list carries the app's own message",
    async (reason) => {
      const { fake, source } = await connected();
      fake.requests.length = 0;
      const started = source.startSession(request);
      fake.reply({ outcome: "failure", reason });
      expect(await started).toEqual({
        outcome: "not-started",
        failure: { message: appFailures[reason] },
      });
      const agents = source.listAgents();
      fake.reply({ outcome: "failure", reason });
      expect(await agents).toEqual({ ok: false, failure: { message: appFailures[reason] } });
    },
  );

  test("a server error of the list carries the server's message and code", async () => {
    const { fake, source } = await connected();
    fake.requests.length = 0;
    const agents = source.listAgents();
    fake.reply({ outcome: "error", code: "internal", message: "It broke." });
    expect(await agents).toEqual({
      ok: false,
      failure: { code: "internal", message: "It broke." },
    });
  });
});

describe("choosing the source", () => {
  test("uses the server source with a valid server part, and the mock source without one", () => {
    const mock = vi.fn(() => createMockSource({ projects: [], sessions: [] }));
    const server = chooseSource({ server: fakeServer().server }, mock);
    expect(server.getConnection().source).toBe("server");
    expect(mock).not.toHaveBeenCalled();
    const sample = chooseSource({}, mock);
    expect(sample.getConnection()).toEqual({ source: "sample" });
    expect(mock).toHaveBeenCalledOnce();
  });
});
