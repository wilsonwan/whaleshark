import { isDeepStrictEqual } from "node:util";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  agentsListResultSchema,
  changedSettingsFeature,
  folderCustomIconsFeature,
  projectChoicesFeature,
  folderAgentsFeature,
  usageChoiceFeature,
  usagePricingFeature,
  gitTextRulesFeature,
  sessionTitleInstructionsFeature,
  settingsEntityId,
  queueActionRevisionsFeature,
  changedVariablesFeature,
  entityListSchema,
  itemExamples,
  timelineItemSchema,
  type Entity,
} from "@whaleshark/protocol";
import { requestClosedText } from "../requests/model";
import type { RequestOutcome } from "../desktop/server";
import {
  connectedState,
  fakeServer,
  liveSource,
  machine,
  onLocal,
  result as resultOf,
  type FakeServer,
} from "../test/server";
import { terminalRecord } from "../test/terminals";
import { chooseSource } from "./choose";
import { noArchived, noCapabilities } from "./data";
import { createMockSource } from "./mock";
import {
  alreadySentText,
  leftQueueText,
  appFailures,
  nameRule,
  pathRule,
  queueFullText,
  unsupportedText,
} from "./project-actions";
import {
  createServerSource,
  maxDetailFetches,
  modelCallTimeoutMs,
  requestMissingText,
  requestUnshowableText,
  subscribeRetryMs,
} from "./server-source";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const emptyState = {
  machines: [],
  projects: [],
  sessions: [],
  settings: null,
  archivedCount: null,
  archived: noArchived,
};

const fakeAgent = { id: "fake", name: "Fake agent", state: "ready", version: null, message: null };

async function listAgentsOnConnect(fake: FakeServer, connection = 1) {
  fake.replyTo("agents.list", {
    outcome: "result",
    connection,
    result: { agents: [fakeAgent] } as never,
  });
  await flush();
}

async function connected(features: string[] = []) {
  const fake = fakeServer(connectedState(1, "0.0.0", features));
  const source = createServerSource(fake.server);
  await flush();
  await listAgentsOnConnect(fake);
  return { fake, source };
}

test("only a computer announcing folder approvals receives the new calls and answer", async () => {
  const older = await connected();
  const before = older.fake.requests.length;
  const answer = { kind: "approval" as const, choice: "allow-folder" };
  expect((await older.source.listFolderApprovals()).ok).toBe(false);
  expect((await older.source.revokeFolderApprovals(["one"])).ok).toBe(false);
  expect((await older.source.answer("session", "request", answer)).ok).toBe(false);
  expect(older.fake.requests).toHaveLength(before);
  const { source, fake } = await connected(["folder-approvals"]);
  const list = source.listFolderApprovals();
  fake.replyTo("folderApprovals.list", resultOf({ approvals: [] }));
  expect(await list).toEqual({ ok: true, value: [] });
  const change = source.revokeFolderApprovals(["one"]);
  expect(fake.requests.at(-1)?.params).toEqual({ ids: ["one"] });
  fake.replyTo("folderApprovals.revoke", resultOf({}));
  expect((await change).ok).toBe(true);
  const yes = source.answer("session", "request", answer);
  expect(fake.requests.at(-1)?.params).toEqual({ session: "session", request: "request", answer });
  fake.replyTo("sessions.answer", resultOf({}));
  expect((await yes).ok).toBe(true);
});

test.each([true, false])(
  "Copilot options follow the negotiated feature (%s)",
  async (supported) => {
    const { source, fake } = await connected(supported ? ["copilot-options"] : []);
    const fields = { contextTier: "big", copilotAgent: "a".repeat(64) };
    const base = { agent: "copilot", project: "p1", model: "two" };
    void source.startSession({
      ...base,
      ...fields,
      mode: null,
      thinkingLevel: null,
      text: "Hello",
    });
    expect(fake.requests.at(-1)?.params).toEqual({ ...base, ...(supported && fields) });
    void source.setModel("s", "two", null, undefined, undefined, null);
    expect(fake.requests.at(-1)?.params).toEqual({
      session: "s",
      model: "two",
      thinkingLevel: null,
      ...(supported && { contextTier: null }),
    });
  },
);

test("automatic archive calls and directory flags follow the connected server", async () => {
  const proposal = { archiveInactive: true, archiveIdleDays: 8, archiveKeepPullRequests: true };
  const old = await connected();
  const before = old.fake.requests.length;
  expect((await old.source.previewArchive(proposal)).ok).toBe(false);
  expect((await old.source.setAutoArchive("s", true)).ok).toBe(false);
  expect((await old.source.updateSettings(proposal)).ok).toBe(false);
  expect(old.fake.requests).toHaveLength(before);
  const { fake, source } = await connected(["automatic-archive"]);
  fake.subscribed(1, {
    epoch: "e1",
    seq: 1,
    reset: true,
    entities: [sessionEntity("s", 1, { neverAutoArchive: true })],
  });
  await flush();
  expect(source.getState()?.sessions[0]?.neverAutoArchive).toBe(true);
  const preview = source.previewArchive(proposal);
  expect(fake.requests.at(-1)?.params).toEqual(proposal);
  fake.replyTo("sessions.previewArchive", resultOf({ count: 2 }));
  expect(await preview).toEqual({ ok: true, value: 2 });
  const save = source.setAutoArchive("s", false);
  expect(fake.requests.at(-1)?.params).toEqual({ session: "s", neverAutoArchive: false });
  fake.replyTo("sessions.setAutoArchive", resultOf({}));
  expect((await save).ok).toBe(true);
});

test("moving folders requires the connected server to offer it and returns the allocated folder", async () => {
  const old = await connected();
  expect((await old.source.moveToFolder("one", "p", "q")).ok).toBe(false);
  expect(old.fake.requests.some((request) => request.method === "sessions.moveToFolder")).toBe(
    false,
  );
  const { source, fake } = await connected(["session-folder-move"]);
  const moved = source.moveToFolder("one", "p", "no-folder");
  expect(fake.requests.at(-1)?.params).toEqual({
    session: "one",
    project: "p",
    destination: "no-folder",
  });
  fake.replyTo("sessions.moveToFolder", resultOf({ project: "fresh" }));
  expect(await moved).toEqual({ ok: true, value: "fresh" });
});

test("private file checks and deletion use the session id and only send an explicit choice", async () => {
  const { source, fake } = await connected(["delete-session", "delete-session-files"]);
  const folder = { path: "/data/without-folder/work", bytes: 4, shared: false };
  const check = source.privateFiles("one");
  expect(fake.requests.at(-1)?.params).toEqual({ session: "one" });
  fake.replyTo("sessions.privateFiles", resultOf({ folder }));
  expect(await check).toEqual({ ok: true, value: { folder } });
  const keep = source.deleteSession("one");
  expect(fake.requests.at(-1)?.params).toEqual({ session: "one" });
  fake.replyTo("sessions.delete", resultOf({ keptPath: folder.path }));
  expect(await keep).toEqual({ ok: true, value: { keptPath: folder.path } });
  const remove = source.deleteSession("two", true);
  expect(fake.requests.at(-1)?.params).toEqual({ session: "two", deleteFiles: true });
  fake.replyTo("sessions.delete", resultOf({}));
  expect(await remove).toEqual({ ok: true, value: {} });
});

test.each([true, false])(
  "a worktree is removed with its session only on a server that can (%s), which gets longer to answer",
  async (can) => {
    const { source, fake } = await connected([
      "delete-session",
      "delete-session-files",
      ...(can ? ["delete-session-worktree"] : []),
    ]);
    const fingerprint = "a".repeat(64);
    const reply = source.deleteSession("one", undefined, fingerprint);
    expect(fake.requests.at(-1)?.options).toEqual(can ? { timeoutMs: 315_000 } : undefined);
    expect(fake.requests.at(-1)?.params).toEqual({
      session: "one",
      ...(can && { removeWorktree: fingerprint }),
    });
    const keptWorktree = { folder: "/data/worktrees/one", message: "It changed." };
    fake.replyTo("sessions.delete", resultOf({ keptWorktree }));
    expect(await reply).toEqual({ ok: true, value: { keptWorktree } });
  },
);

const directoryRequests = (fake: FakeServer) =>
  fake.requests.filter((request) => request.method !== "agents.list");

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
    expect(source.getState()).toEqual({ ...emptyState });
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
    fake.setState({ state: "not-running", connectedBefore: true, ...onLocal });
    fake.setState(connectedState(2));
    expect(directoryRequests(fake)[0]).toMatchObject({
      params: { cursor: { epoch: "e1", seq: 1 } },
    });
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
    fake.subscribed(1, {
      epoch: "e1",
      seq: 2,
      reset: true,
      entities: [machine("forge", 1), { kind: "worktree", id: "w", seq: 2, data: {} } as never],
    });
    await flush();
    expect(machineName(source)).toBe("forge");
    expect(source.getState()).toEqual({ ...emptyState });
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
    fake.setState(connectedState(2));
    expect(directoryRequests(fake)).toHaveLength(1);
    expect(source.getConnection()).toMatchObject({ tooOld: false });
  });

  test("a subscription cut by a lost connection is made again on the next connection", async () => {
    const { fake, source } = await connected();
    fake.reply({ outcome: "failure", reason: "connection_lost" });
    await flush();
    expect(fake.requests).toHaveLength(0);
    fake.setState(connectedState(2));
    expect(directoryRequests(fake)).toHaveLength(1);
    expect(source.getState()).toBeUndefined();
  });

  test("a subscription that times out is made again after a wait", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeServer(connectedState(1));
      createServerSource(fake.server);
      await vi.advanceTimersByTimeAsync(0);
      fake.replyTo("directory.subscribe", { outcome: "failure", reason: "timeout" });
      await vi.advanceTimersByTimeAsync(subscribeRetryMs - 1);
      expect(directoryRequests(fake)).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(directoryRequests(fake)).toHaveLength(1);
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
    expect(directoryRequests(fake)).toHaveLength(0);
  });

  test("events that arrive before the reply are held, then judged", async () => {
    const { fake, source } = await connected();
    fake.changed(1, "e1", 1, 2, [machine("b", 2)]);
    fake.changed(1, "e1", 2, 3, [machine("c", 3)]);
    fake.changed(1, "e1", 3, 4, [machine("d", 4)]);
    fake.subscribed(1, { epoch: "e1", seq: 2, reset: true, entities: [machine("b", 2)] });
    await flush();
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
    fake.setState({ state: "not-running", connectedBefore: true, ...onLocal });
    expect(source.getState()).toEqual({ ...emptyState });
    expect(source.cursor).toEqual({ epoch: "e1", seq: 2 });
    expect(source.getConnection()).toMatchObject({ machine: "forge", live: false });
    fake.setState(connectedState(2));
    expect(source.getConnection()).toMatchObject({ live: false });
    fake.subscribed(2, { epoch: "e1", seq: 2, reset: false, entities: [] });
    await flush();
    expect(source.getConnection()).toMatchObject({ live: true });
  });

  test("a state change reported while the first read is on its way wins", async () => {
    const fake = fakeServer({ state: "not-running", connectedBefore: false, ...onLocal });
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
      ...emptyState,
      projects: [{ machine: "local", id: "p1", name: "One", path: "/code/p1", trust: null }],
    });
    expect(listener).toHaveBeenCalledWith({
      projects: [{ machine: "local", id: "p1", name: "One", path: "/code/p1", trust: null }],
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
    expect(source.getState()?.projects).toEqual([
      { machine: "local", id: "p1", name: "One", path: "/code/p1", trust: null },
    ]);
    const listener = vi.fn();
    source.subscribe(listener);
    fake.changed(2, "e1", 2, 3, [projectEntity("p2", "Two", 3)]);
    expect(source.getState()?.projects.map((project) => project.id)).toEqual(["p1", "p2"]);
    fake.changed(2, "e1", 3, 4, [projectEntity("p1", "Renamed", 4)]);
    expect(source.getState()?.projects).toEqual([
      { machine: "local", id: "p1", name: "Renamed", path: "/code/p1", trust: null },
      { machine: "local", id: "p2", name: "Two", path: "/code/p2", trust: null },
    ]);
    expect(listener).toHaveBeenLastCalledWith({
      projects: [{ machine: "local", id: "p1", name: "Renamed", path: "/code/p1", trust: null }],
      sessions: [],
      removedProjects: [],
      removedSessions: [],
    });
    listener.mockClear();
    fake.changed(2, "e1", 4, 5, [machine("other", 5)]);
    expect(listener).not.toHaveBeenCalled();
  });

  test("fields of a project's data that the source does not know are ignored, and its trust is kept", async () => {
    const { fake, source } = await connected();
    fake.subscribed(1, {
      epoch: "e1",
      seq: 1,
      reset: true,
      entities: [projectEntity("p1", "One", 1, { colour: "blue", trust: "trusted" })],
    });
    await flush();
    expect(source.getState()?.projects).toEqual([
      { machine: "local", id: "p1", name: "One", path: "/code/p1", trust: "trusted" },
    ]);
  });

  test("a restored folder reaches listeners even when its path stays the same", async () => {
    const { fake, source } = await connected();
    fake.subscribed(1, {
      epoch: "e1",
      seq: 1,
      reset: true,
      entities: [projectEntity("p1", "One", 1, { folderMissing: true })],
    });
    await flush();
    expect(source.getState()?.projects[0]?.folderMissing).toBe(true);
    const listener = vi.fn();
    source.subscribe(listener);
    fake.changed(1, "e1", 1, 2, [projectEntity("p1", "One", 2, { folderMissing: false })]);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        projects: [expect.objectContaining({ id: "p1", folderMissing: false })],
      }),
    );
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
    expect(source.getState()?.projects).toEqual([
      { machine: "local", id: "p2", name: "Two", path: "/code/p2", trust: null },
    ]);
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ removedProjects: ["p1"] }));
  });
});

test("a deletion on another client drops just that session and its archive count", async () => {
  const { fake, source } = await connected();
  fake.subscribed(1, {
    epoch: "e1",
    seq: 3,
    reset: true,
    entities: [
      projectEntity("p1", "One", 1),
      sessionEntity("s1", 2, { archivedAt: 1 }),
      sessionEntity("s2", 3),
    ],
  });
  await flush();
  const listener = vi.fn();
  source.subscribe(listener);
  fake.changed(1, "e1", 3, 4, [
    {
      kind: "machine",
      id: "machine-1",
      seq: 4,
      data: { name: "forge", deletedSession: "s1", archivedSessions: 0 },
    },
  ]);
  expect(source.getState()?.sessions.map((row) => row.id)).toEqual(["s2"]);
  expect(listener).toHaveBeenCalledWith(
    expect.objectContaining({ removedSessions: ["s1"], deletedSessions: ["s1"], archivedCount: 0 }),
  );
});

describe("a removed project", () => {
  test("its tombstone drops the project and its sessions, and keeps the others", async () => {
    const { fake, source } = await connected();
    fake.subscribed(1, {
      epoch: "e1",
      seq: 4,
      reset: true,
      entities: [
        projectEntity("p1", "One", 1),
        projectEntity("p2", "Two", 2),
        sessionEntity("s1", 3),
        sessionEntity("s2", 4, { project: "p2" }),
      ],
    });
    await flush();
    const listener = vi.fn();
    source.subscribe(listener);
    fake.changed(1, "e1", 4, 5, [{ kind: "project", id: "p1", seq: 5, data: { removed: true } }]);
    expect(source.getState()?.projects.map((project) => project.id)).toEqual(["p2"]);
    expect(source.getState()?.sessions.map((session) => session.id)).toEqual(["s2"]);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        removedProjects: ["p1"],
        removedOnServer: ["p1"],
        removedSessions: ["s1"],
      }),
    );
  });

  test.each([false, true])(
    "removal sends the count only when supported (%s) and gives the kept worktrees",
    async (supported) => {
      const { fake, source } = await connected(supported ? ["project-removal-count"] : []);
      fake.requests.length = 0;
      const counted = source.projectRemoval("p1");
      expect(fake.requests[0]).toMatchObject({ method: "projects.removal", params: { id: "p1" } });
      const removal = {
        sessions: 2,
        running: 0,
        terminals: 0,
        automations: 0,
        variables: 0,
        worktrees: 0,
        kept: { count: 0, listed: [] },
      };
      fake.reply({ outcome: "result", connection: 1, result: removal });
      expect(await counted).toEqual({ ok: true, value: removal });
      const removed = source.removeProject("p1", removal.sessions);
      expect(fake.requests[0]).toMatchObject({ method: "projects.remove", params: { id: "p1" } });
      expect(fake.requests[0]?.params).toEqual(
        supported ? { id: "p1", sessions: 2 } : { id: "p1" },
      );
      const kept = { count: 1, listed: [{ folder: "/w/a", branch: "a" }] };
      fake.reply({ outcome: "result", connection: 1, result: { kept } });
      expect(await removed).toEqual({ ok: true, value: kept });
    },
  );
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
      value: { machine: "local", id: "p1", name: "a", path: "/home/u/code/a", trust: null },
    });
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
      message: "/code/a is already added, as a",
    });
    expect(await added).toEqual({
      ok: false,
      failure: { code: "already_added", message: "/code/a is already added, as a" },
    });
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
      {
        id: "claudecode",
        tools: true,
        canWriteTitles: true,
        name: "Claude Code",
        state: "ready",
        version: "2.1.0",
        message: null,
      },
      {
        id: "other",
        tools: false,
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
  const request = {
    project: "p1",
    agent: "claudecode",
    text: "Hello",
    mode: null,
    model: null,
    thinkingLevel: null,
  };

  test("listing agents sends agents.list and maps every field, an unknown state to unknown", async () => {
    const { fake, source } = await connected();
    fake.requests.length = 0;
    const agents = source.listAgents();
    expect(fake.requests[0]).toMatchObject({ method: "agents.list", params: {} });
    fake.reply({ outcome: "result", connection: 1, result: listed as never });
    await agents;
    expect(source.canWriteTitles?.("claudecode")).toBe(true);
    expect(source.canWriteTitles?.("other")).toBe(false);
    expect(source.canWriteTitles?.("missing")).toBe(false);
    expect(await agents).toEqual({
      ok: true,
      value: [
        {
          id: "claudecode",
          tools: true,
          canWriteTitles: true,
          name: "Claude Code",
          state: "ready",
          version: "2.1.0",
          message: null,
          modes: null,
          capabilities: noCapabilities,
        },
        {
          id: "other",
          tools: false,
          name: "Other",
          state: "signed-out",
          version: null,
          message: "Sign in, then try again.",
          modes: null,
          capabilities: noCapabilities,
        },
        {
          id: "future",
          name: "Future",
          state: "unknown",
          version: "9",
          message: "Hm.",
          modes: null,
          capabilities: noCapabilities,
        },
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
});

function sessionEntity(id: string, seq: number, data: object = {}): Entity {
  return {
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
  } as Entity;
}

const settingsEntity = (seq: number, mode = "full-access", trust = "ask"): Entity =>
  ({
    kind: "settings",
    id: "machine",
    seq,
    data: { defaultPermissionMode: mode, defaultProjectTrust: trust, titleWriter: null },
  }) as Entity;

test("a terminal change during listing, a missed event and a disconnect update just the right session rows", async () => {
  const { fake, source } = await liveSource({
    state: connectedState(1, "1", ["session-servers"]),
    entities: [sessionEntity("s1", 1), sessionEntity("s2", 1)],
  });
  const records = (id: string) =>
    source.getState()?.sessions.find((session) => session.id === id)?.terminals;
  const idle = terminalRecord();
  const busy = terminalRecord({ foreground: "runner" });
  const other = terminalRecord({ id: "other", target: { session: "s2" } });
  fake.emit({ kind: "event", connection: 1, name: "terminals.changed", data: { terminal: busy } });
  fake.emit({
    kind: "event",
    connection: 1,
    name: "terminals.removed",
    data: { terminal: "other" },
  });
  fake.replyTo("terminals.list", resultOf({ terminals: [idle, other] }));
  await flush();
  expect(records("s1")).toEqual([busy]);
  expect(records("s2")).toBeUndefined();
  fake.changed(1, "e1", 1, 2, [sessionEntity("s1", 2, { title: "Changed" })]);
  expect(records("s1")).toEqual([busy]);
  fake.emit({ kind: "invalid" });
  fake.subscribed(1, { epoch: "e1", seq: 2, reset: false, entities: [] });
  await flush();
  fake.replyTo("terminals.list", resultOf({ terminals: [other] }));
  await flush();
  expect(records("s1")).toBeUndefined();
  expect(records("s2")).toEqual([other]);
  fake.setState({ state: "connecting", ...onLocal });
  expect(records("s2")).toBeUndefined();
  fake.emit({ kind: "event", connection: 1, name: "terminals.changed", data: { terminal: busy } });
  expect(records("s1")).toBeUndefined();
});

test("an earlier connection and an older server cannot receive a listener stop", async () => {
  const { fake, source } = await liveSource({ state: connectedState(1, "1", ["session-servers"]) });
  expect((await source.stopPort("s1", "old", 2)).ok).toBe(false);
  const pending = source.stopPort("s1", "issued", 1);
  expect(fake.requests.find(({ method }) => method === "ports.stop")).toMatchObject({
    params: { session: "s1", stopToken: "issued" },
    options: { connection: 1 },
  });
  fake.setState({ state: "connecting", ...onLocal });
  fake.replyTo("ports.stop", resultOf({}));
  expect((await pending).ok).toBe(false);
  const prior = await liveSource({ state: connectedState(1, "1", ["session-ports"]) });
  expect((await prior.source.stopPort("s1", "issued", 1)).ok).toBe(false);
  expect(prior.fake.waiting()).not.toContain("ports.stop");
});

describe("approvals through the directory", () => {
  const summary = (kind: string) => ({ id: "r1", kind, at: 5, seq: 7 });

  async function withEntities(...entities: Entity[]) {
    const context = await connected();
    context.fake.subscribed(1, { epoch: "e1", seq: 10, reset: true, entities });
    await flush();
    return context;
  }

  test("compact linked sessions show the same archive, parent and limit state", async () => {
    const pullRequest = {
      number: 42,
      state: "open",
      checks: "none",
      pending: 0,
      failed: 0,
      watch: null,
    };
    const read = async (fields: object) => {
      const [session] = entityListSchema.parse([
        sessionEntity("s1", 1, { pullRequest, ...fields }),
      ]);
      const { source } = await withEntities(session!);
      return source.getState()!.sessions[0]!;
    };
    const row = await read({});
    expect(row).toMatchObject({ archivedAt: null, parent: null, pullRequest });
    expect(row).toStrictEqual(await read({ parent: null, limitWait: null, archivedAt: null }));
  });
  test("a session has links only from a server that keeps several, counting none while none are linked", async () => {
    const read = async (features: string[], data: object = {}) => {
      const fake = fakeServer(connectedState(1, "0.0.0", features));
      const source = createServerSource(fake.server);
      await flush();
      fake.subscribed(1, {
        epoch: "e1",
        seq: 1,
        reset: true,
        entities: [sessionEntity("s1", 1, data)],
      });
      await flush();
      return source.getState()!.sessions[0]!;
    };
    expect(await read([])).not.toHaveProperty("links");
    expect((await read(["session-links"])).links).toEqual({ pulls: 0, issues: 0, state: null });
    const links = { pulls: 2, issues: 1, state: "from-later" };
    expect((await read(["session-links"], { links })).links).toEqual(links);
  });

  test("Forge uses server comparison checks only when announced", async () => {
    for (const features of [[], ["forge-comparison"]]) {
      const fake = fakeServer(connectedState(1, "0.0.0", features));
      const source = createServerSource(fake.server);
      await flush();
      expect(source.forge("p").checksComparison).toBe(features.length > 0);
    }
  });

  test("only asks a server offering favicons and sends just the hostname", async () => {
    for (const features of [[], ["favicons"]]) {
      const fake = fakeServer(connectedState(1, "0.0.0", features));
      const source = createServerSource(fake.server);
      await flush();
      const answer = source.favicon("s1", "atlas.example");
      if (!features.length) {
        expect(fake.waiting()).not.toContain("images.favicon");
        expect(await answer).toEqual({ ok: true, value: null });
        continue;
      }
      expect(fake.requests.at(-1)?.params).toEqual({ host: "atlas.example" });
      fake.replyTo("images.favicon", {
        outcome: "result",
        connection: 1,
        result: { icon: { type: "image/png", data: "AA==" } },
      });
      expect(await answer).toEqual({ ok: true, value: "data:image/png;base64,AA==" });
    }
  });

  test("a links request reaches the server, and its refusal and a lost connection come back", async () => {
    const { fake, source } = await withEntities(sessionEntity("s1", 1));
    const listed = source.links("links.list", { session: "s1" });
    const empty = { pulls: [], issues: [], stacks: [] };
    fake.replyTo("links.list", { outcome: "result", connection: 1, result: empty });
    expect(await listed).toEqual({ ok: true, value: empty });
    const added = source.links("links.add", { session: "s1", number: 4 });
    fake.replyTo("links.add", { outcome: "error", code: "limit_reached", message: "Full." });
    expect(await added).toMatchObject({ failure: { code: "limit_reached", message: "Full." } });
    expect(await source.links("links.add", { session: "s1" })).toMatchObject({ ok: false });
    const lost = source.links("links.refresh", { session: "s1" });
    fake.replyTo("links.refresh", { outcome: "failure", reason: "connection_lost" });
    expect(await lost).toMatchObject({ ok: false });
  });

  test("a needs-you session holds its request summary, its agent and its mode", async () => {
    const { source } = await withEntities(
      sessionEntity("s1", 1, { state: "needs-you", request: summary("approval"), mode: "ask" }),
    );
    expect(source.getState()?.sessions[0]).toMatchObject({
      state: "needs-you",
      agent: "fake",
      mode: "ask",
      request: { id: "r1", kind: "approval", at: 5, seq: 7 },
    });
  });

  test.each([
    ["approval", "approval"],
    ["question", "question"],
    ["trust", "trust"],
    ["secret", "secret"],
    ["from-later", "unknown"],
  ])("a %s summary reads as %s", async (kind, read) => {
    const { source } = await withEntities(
      sessionEntity("s1", 1, { state: "needs-you", request: summary(kind) }),
    );
    expect(source.getState()?.sessions[0]?.request?.kind).toBe(read);
  });

  test("a needs-you session with no request is working, and a mode that is absent is null", async () => {
    const { source } = await withEntities(
      sessionEntity("s1", 1, { state: "needs-you" }),
      sessionEntity("s2", 2, { state: "needs-you", request: null }),
    );
    for (const session of source.getState()!.sessions) {
      expect(session).toMatchObject({ state: "working", mode: null });
      expect(session.request).toBeUndefined();
    }
  });

  test("a mode change and a trust change each reach the listener", async () => {
    const { fake, source } = await withEntities(
      sessionEntity("s1", 1, { mode: "ask" }),
      projectEntity("p1", "One", 2),
    );
    const listener = vi.fn();
    source.subscribe(listener);
    fake.changed(1, "e1", 10, 11, [sessionEntity("s1", 11, { mode: "full-access" })]);
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessions: [expect.objectContaining({ mode: "full-access" })] }),
    );
    fake.changed(1, "e1", 11, 12, [projectEntity("p1", "One", 12, { trust: "trusted" })]);
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({ projects: [expect.objectContaining({ trust: "trusted" })] }),
    );
    expect(source.getState()?.projects[0]?.trust).toBe("trusted");
  });

  test("the model API comes from settings and only a check failure can supply provider wording", async () => {
    const endpoint = { kind: "openai", address: "https://models.example.test/v1" } as const;
    const titleApi = { ...endpoint, model: "sample" };
    const { fake, source } = await withEntities({
      kind: "settings",
      id: "machine",
      seq: 1,
      data: {
        defaultPermissionMode: "ask",
        defaultProjectTrust: "ask",
        titleWriter: "api",
        titleApi,
      },
    } as Entity);
    expect(source.getState()?.settings).toMatchObject({ titleWriter: "api", titleApi });
    const key = "sample-key";
    const saving = source.setTitleKey({ ...endpoint, key });
    fake.replyTo("titleApi.setKey", { outcome: "error", code: "invalid_params", message: key });
    expect(JSON.stringify(await saving)).not.toContain(key);
    const refused = source.checkTitleApi({ endpoint, key });
    fake.replyTo("titleApi.check", {
      outcome: "error",
      code: "failed",
      message: `Rejected ${key}`,
    });
    expect(JSON.stringify(await refused)).not.toContain(key);
    const check = source.checkTitleApi({ endpoint });
    const message = "The model API refused the key.";
    fake.replyTo("titleApi.check", { outcome: "error", code: "failed", message });
    expect(await check).toMatchObject({ ok: false, failure: { message } });
  });

  test("the settings are in the state, and a change of them is reported", async () => {
    const { fake, source } = await withEntities(settingsEntity(1));
    expect(source.getState()?.settings).toEqual({
      defaultPermissionMode: "full-access",
      defaultProjectTrust: "ask",
      titleWriter: null,
    });
    const listener = vi.fn();
    source.subscribe(listener);
    fake.changed(1, "e1", 10, 11, [settingsEntity(11, "ask", "trusted")]);
    const next = {
      defaultPermissionMode: "ask",
      defaultProjectTrust: "trusted",
      titleWriter: null,
    };
    expect(listener).toHaveBeenCalledWith({
      projects: [],
      sessions: [],
      removedProjects: [],
      removedSessions: [],
      settings: next,
    });
    expect(source.getState()?.settings).toEqual(next);
    fake.changed(1, "e1", 11, 12, [settingsEntity(12, "ask", "trusted")]);
    expect(listener).toHaveBeenCalledOnce();
  });

  test("sessions take the new name of an agent once the person's names change", async () => {
    const settings = (seq: number, agentDetails: object) =>
      ({
        kind: "settings",
        id: "machine",
        seq,
        data: { defaultPermissionMode: "ask", defaultProjectTrust: "ask", agentDetails },
      }) as Entity;
    const { fake, source } = await withEntities(settings(1, {}), sessionEntity("s1", 2));
    const listings = () => fake.requests.filter(({ method }) => method === "agents.list").length;
    const before = listings();
    expect(source.getState()?.sessions[0]?.agentName).toBe("Fake agent");
    fake.changed(1, "e1", 10, 11, [settings(11, { fake: { name: "Night shift" } })]);
    expect(source.getState()?.settings?.agentDetails).toEqual({ fake: { name: "Night shift" } });
    expect(listings()).toBe(before + 1);
    const listed = source.listAgents();
    expect(listings()).toBe(before + 1);
    fake.replyTo(
      "agents.list",
      resultOf({ agents: [{ ...fakeAgent, name: "Night shift", usualName: "Fake agent" }] }),
    );
    expect(await listed).toMatchObject({
      value: [{ name: "Night shift", usualName: "Fake agent" }],
    });
    expect(source.getState()?.sessions[0]?.agentName).toBe("Night shift");
    const answered = listings();
    fake.changed(1, "e1", 11, 12, [settings(12, { fake: { name: "Night shift" } })]);
    expect(listings()).toBe(answered);
  });

  test("a reset without the settings reports that the source has none", async () => {
    const { fake, source } = await withEntities(settingsEntity(1));
    const listener = vi.fn();
    source.subscribe(listener);
    fake.emit({ kind: "invalid" });
    fake.subscribed(1, { epoch: "e2", seq: 1, reset: true, entities: [] });
    await flush();
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ settings: null }));
    expect(source.getState()?.settings).toBeNull();
  });
});

const items = itemExamples.map((item) => timelineItemSchema.parse(item));
const openRequest = items.find((item) => item.kind === "request" && item.outcome === "open")!;
const closedRequest = items.find((item) => item.kind === "request" && item.outcome === "answered")!;
const requestIdOf = (item: (typeof items)[number]) => (item.kind === "request" ? item.request : "");

describe("a request's details", () => {
  const waitingFor = (request: string, seq = 7) => ({
    id: request,
    kind: "approval",
    at: 5,
    seq,
  });

  async function needing(request = requestIdOf(openRequest), kind = "approval") {
    const context = await connected();
    context.fake.subscribed(1, {
      epoch: "e1",
      seq: 10,
      reset: true,
      entities: [
        sessionEntity("s1", 1, { state: "needs-you", request: { ...waitingFor(request), kind } }),
      ],
    });
    await flush();
    context.fake.requests.length = 0;
    return context;
  }

  const page = (...found: typeof items): RequestOutcome<"timeline.fetch"> => ({
    outcome: "result",
    connection: 1,
    result: { items: found, older: true },
  });

  test("fetches the page before the summary's seq plus one, and takes its newest item", async () => {
    const { fake, source } = await needing();
    const asked = source.requestDetails("s1", requestIdOf(openRequest));
    expect(fake.requests[0]).toMatchObject({
      method: "timeline.fetch",
      params: { session: "s1", before: 8 },
    });
    fake.reply(page(items[0]!, openRequest));
    const result = await asked;
    expect(result).toMatchObject({ ok: true, value: { id: requestIdOf(openRequest) } });
    expect(result.ok && result.value.kind).toBe("approval");
  });

  test.each(["provided", "declined", "refused", "rejected", "closed", "lost"])(
    "a %s secret answer leaves only the request details",
    async (action) => {
      const item = items.find(
        (i) => i.kind === "request" && i.details.kind === "secret" && i.outcome === "open",
      );
      if (item?.kind !== "request" || item.details.kind !== "secret") throw new Error();
      const id = item.request;
      const { fake, source } = await needing(id, "secret");
      const details = source.requestDetails("s1", id);
      fake.reply(page(item));
      const expected = {
        ok: true,
        value: { id, kind: "secret", what: item.details.label, why: item.details.reason },
      };
      expect(await details).toEqual(expected);
      const invented = "  case 🐳 218  ";
      const value = action === "declined" || action === "rejected" ? null : invented;
      const result = source.answer("s1", id, { kind: "secret", value });
      expect(fake.waiting()).toEqual(["sessions.answer"]);
      expect(
        isDeepStrictEqual(fake.requests[0]?.params, {
          session: "s1",
          request: id,
          answer: { kind: "secret", value },
        }),
      ).toBe(true);
      if (action === "closed")
        fake.reply({ outcome: "error", code: "request_closed", message: invented });
      else if (action === "lost") fake.reply({ outcome: "failure", reason: "connection_lost" });
      else if (action === "refused")
        fake.reply({ outcome: "error", code: "invalid_params", message: "Refused " + invented });
      else if (action === "rejected")
        fake.reply({ outcome: "error", code: "other", message: invented });
      else fake.reply({ outcome: "result", connection: 1, result: {} });
      const outcome = await result;
      expect(
        JSON.stringify([
          outcome,
          source.getState(),
          await source.requestDetails("s1", id),
        ]).includes(invented),
      ).toBe(false);
      expect(outcome.ok).toBe(action === "provided" || action === "declined");
      if (action === "refused" || action === "rejected")
        expect(!outcome.ok && outcome.failure.message).toBe(
          action === "refused"
            ? "The secret answer is invalid."
            : "The server could not take this answer.",
        );
      if (action === "closed")
        expect(outcome).toEqual({
          ok: false,
          failure: { code: "request_closed", message: requestClosedText },
        });
      if (action === "lost") {
        fake.setState(connectedState(2));
        await flush();
        fake.subscribed(2, { epoch: "e1", seq: 10, reset: false, entities: [] });
        await listAgentsOnConnect(fake, 2);
      }
      expect(fake.waiting()).toEqual([]);
      expect(await source.requestDetails("s1", id)).toEqual(expected);
    },
  );

  test("keeps the details until the request closes, and shares one fetch between callers", async () => {
    const { fake, source } = await needing();
    const id = requestIdOf(openRequest);
    const [first, second] = [source.requestDetails("s1", id), source.requestDetails("s1", id)];
    expect(fake.requests).toHaveLength(1);
    fake.reply(page(openRequest));
    expect(await second).toEqual(await first);
    expect(await source.requestDetails("s1", id)).toEqual(await first);
    expect(fake.requests).toHaveLength(0);
    fake.changed(1, "e1", 10, 11, [
      sessionEntity("s1", 11, { state: "needs-you", request: waitingFor("other", 9) }),
    ]);
    fake.changed(1, "e1", 11, 12, [
      sessionEntity("s1", 12, { state: "needs-you", request: waitingFor(id) }),
    ]);
    void source.requestDetails("s1", id);
    expect(fake.requests).toHaveLength(1);
  });

  test("a request the summary does not name fails as closed, with no fetch", async () => {
    const { fake, source } = await needing();
    expect(await source.requestDetails("s1", "nope")).toEqual({
      ok: false,
      failure: { message: requestClosedText },
    });
    expect(await source.requestDetails("gone", "nope")).toMatchObject({ ok: false });
    expect(fake.requests).toHaveLength(0);
  });

  test("a failure is not kept: the next ask fetches again", async () => {
    const { fake, source } = await needing();
    const id = requestIdOf(openRequest);
    const failing = source.requestDetails("s1", id);
    fake.reply({ outcome: "failure", reason: "timeout" });
    expect(await failing).toEqual({ ok: false, failure: { message: appFailures.timeout } });
    const again = source.requestDetails("s1", id);
    expect(fake.requests).toHaveLength(1);
    fake.reply(page(openRequest));
    expect(await again).toMatchObject({ ok: true });
  });

  test("an item that is missing, closed or unshowable fails with a message for people", async () => {
    const { fake, source } = await needing();
    const id = requestIdOf(openRequest);
    const missing = source.requestDetails("s1", id);
    fake.reply(page(items[0]!));
    expect(await missing).toEqual({ ok: false, failure: { message: requestMissingText } });
    const closed = source.requestDetails("s1", id);
    fake.reply(page({ ...closedRequest, request: id } as never));
    expect(await closed).toEqual({ ok: false, failure: { message: requestClosedText } });
    const unknown = source.requestDetails("s1", id);
    fake.reply(page({ id: "x", seq: 7, rev: 1, time: 1, kind: "unknown" }));
    expect(await unknown).toEqual({ ok: false, failure: { message: requestMissingText } });
    const odd = source.requestDetails("s1", id);
    fake.reply(page({ ...openRequest, details: { kind: "approval", choices: [] } } as never));
    expect(await odd).toEqual({ ok: false, failure: { message: requestUnshowableText } });
  });

  test("a server error maps to its message, and request_closed to its own text", async () => {
    const { fake, source } = await needing();
    const id = requestIdOf(openRequest);
    const broken = source.requestDetails("s1", id);
    fake.reply({ outcome: "error", code: "internal", message: "It broke." });
    expect(await broken).toEqual({
      ok: false,
      failure: { code: "internal", message: "It broke." },
    });
    const closed = source.requestDetails("s1", id);
    fake.reply({ outcome: "error", code: "request_closed", message: "Closed." });
    expect(await closed).toEqual({
      ok: false,
      failure: { code: "request_closed", message: requestClosedText },
    });
  });

  test("fetches at most four at once, and the rest wait their turn", async () => {
    const { fake, source } = await connected();
    const ids = Array.from({ length: maxDetailFetches + 2 }, (_, index) => `r${index}`);
    fake.subscribed(1, {
      epoch: "e1",
      seq: 10,
      reset: true,
      entities: ids.map((id, index) =>
        sessionEntity(`s${index}`, index + 1, { state: "needs-you", request: waitingFor(id) }),
      ),
    });
    await flush();
    fake.requests.length = 0;
    const asked = ids.map((id, index) => source.requestDetails(`s${index}`, id));
    await flush();
    expect(fake.requests).toHaveLength(maxDetailFetches);
    fake.reply(page({ ...openRequest, request: ids[0]! } as never));
    await flush();
    expect(fake.requests).toHaveLength(maxDetailFetches);
    expect(fake.requests.at(-1)?.params).toMatchObject({ session: `s${maxDetailFetches}` });
    while (fake.requests.length > 0) {
      const params = fake.requests[0]!.params as { session: string };
      fake.reply(page({ ...openRequest, request: ids[Number(params.session.slice(1))]! } as never));
      await flush();
    }
    expect((await Promise.all(asked)).every((result) => result.ok)).toBe(true);
  });
});

describe("answering and the other actions", () => {
  async function call<T>(
    act: (source: Awaited<ReturnType<typeof connected>>["source"]) => Promise<T>,
  ) {
    const { fake, source } = await connected();
    fake.requests.length = 0;
    const result = act(source);
    return { fake, result };
  }

  test.each([true, false])(
    "the other computer takes files with answers only when announced (%s)",
    async (supported) => {
      const fake = fakeServer(
        connectedState(1, "0.0.0", supported ? ["answer-attachments"] : [], "studio"),
      );
      const source = createServerSource(fake.server);
      await flush();
      await listAgentsOnConnect(fake);
      fake.requests.length = 0;
      const result = source.answer("s1", "r1", {
        kind: "question",
        answers: [
          {
            chosen: [],
            written: null,
            attachments: [{ name: "plan.txt", id: "plan", kind: "file", size: 2, mediaType: null }],
          },
        ],
      });
      if (!supported) {
        expect((await result).ok).toBe(false);
        expect(fake.requests).toEqual([]);
      } else {
        expect(fake.requests[0]).toMatchObject({
          method: "sessions.answer",
          params: {
            session: "s1",
            request: "r1",
            answer: {
              kind: "question",
              answers: [{ chosen: [], written: null, attachments: ["plan"] }],
            },
          },
        });
        fake.reply({ outcome: "result", connection: 1, result: {} });
        expect((await result).ok).toBe(true);
      }
      source.close();
    },
  );

  test("an approval, a question, a dismissal and a trust answer call sessions.answer", async () => {
    const answers = [
      [{ kind: "approval", choice: "once" } as const, { kind: "approval", choice: "once" }],
      [
        { kind: "question", answers: [{ chosen: ["A"], written: null }] } as const,
        { kind: "question", answers: [{ chosen: ["A"], written: null }] },
      ],
      [{ kind: "question", answers: null } as const, { kind: "question", answers: null }],
      [{ kind: "trust", trusted: true } as const, { kind: "trust", trusted: true }],
    ] as const;
    for (const [given, sent] of answers) {
      const { fake, result } = await call((source) => source.answer("s1", "r1", given));
      expect(fake.requests[0]).toMatchObject({
        method: "sessions.answer",
        params: { session: "s1", request: "r1", answer: sent },
      });
      fake.reply({ outcome: "result", connection: 1, result: {} });
      expect(await result).toEqual({ ok: true, value: undefined });
    }
  });

  test("a closed request fails with its own text and the server's code; other errors keep the server's message", async () => {
    const closed = await call((source) =>
      source.answer("s1", "r1", { kind: "trust", trusted: true }),
    );
    closed.fake.reply({ outcome: "error", code: "request_closed", message: "It is closed." });
    expect(await closed.result).toEqual({
      ok: false,
      failure: { code: "request_closed", message: requestClosedText },
    });
    const invalid = await call((source) => source.setMode("s1", "ask"));
    invalid.fake.reply({ outcome: "error", code: "mode_unavailable", message: "Not offered." });
    expect(await invalid.result).toEqual({
      ok: false,
      failure: { code: "mode_unavailable", message: "Not offered." },
    });
  });

  test.each([
    [
      "setMode",
      (s: ReturnType<typeof createServerSource>) => s.setMode("s1", "accept-edits"),
      "sessions.setMode",
      { session: "s1", mode: "accept-edits" },
    ],
    [
      "setProjectChoices",
      (s: ReturnType<typeof createServerSource>) =>
        s.setProjectChoices("p1", { startMode: null, icon: "" }),
      "projects.setChoices",
      { project: "p1", startMode: null, icon: "" },
    ],
    [
      "setProjectSecret on an older server",
      (s: ReturnType<typeof createServerSource>) => s.setProjectSecret("p1", "NEW", "plain", "OLD"),
      "projects.setSecret",
      { project: "p1", name: "NEW", value: "plain" },
    ],
    [
      "setAgentSecret on an older server",
      (s: ReturnType<typeof createServerSource>) => s.setAgentSecret("fake", "NEW", "plain", "OLD"),
      "agents.setSecret",
      { agent: "fake", name: "NEW", value: "plain" },
    ],
    [
      "setProjectTrust",
      (s: ReturnType<typeof createServerSource>) => s.setProjectTrust("p1", "trusted"),
      "projects.setTrust",
      { project: "p1", trust: "trusted" },
    ],
    [
      "updateSettings",
      (s: ReturnType<typeof createServerSource>) =>
        s.updateSettings({ defaultProjectTrust: "untrusted" }),
      "settings.update",
      { defaultProjectTrust: "untrusted" },
    ],
  ])("%s calls its method with its params", async (_, act, method, params) => {
    const { fake, result } = await call(act);
    expect(fake.requests[0]).toMatchObject({ method, params });
    expect(Object.keys(fake.requests[0]!.params as object)).toEqual(Object.keys(params));
    fake.reply({ outcome: "result", connection: 1, result: {} });
    expect(await result).toEqual({ ok: true, value: undefined });
  });

  test.each([
    { features: [changedVariablesFeature], sent: { changed: ["B"] } },
    { features: [], sent: {} },
  ])("names the changed variables to a server with $features", async ({ features, sent }) => {
    const fake = fakeServer(connectedState(1, "0.0.0", features));
    const source = createServerSource(fake.server);
    await flush();
    const env = [{ name: "A", value: "1" }];
    void source.setProjectVariables("p1", env, ["B"]);
    await flush();
    const request = fake.requests.find(({ method }) => method === "projects.setVariables");
    expect(request?.params).toEqual({ project: "p1", env, ...sent });
  });

  test.each([
    { features: [changedSettingsFeature], sent: true },
    { features: [], sent: false },
  ])("names the changed entries of a list to a server with $features", async (known) => {
    const fake = fakeServer(connectedState(1, "0.0.0", known.features));
    const source = createServerSource(fake.server);
    await flush();
    const change = { agentPreferences: { x: { off: true } } };
    const changed = { agentPreferences: ["x/off"] };
    void source.updateSettings({ ...change, changed });
    await flush();
    const request = fake.requests.find(({ method }) => method === "settings.update");
    expect(request?.params).toEqual({ ...change, ...(known.sent && { changed }) });
  });

  test("a server with only changed-settings gets the whole quick reply map", async () => {
    const fake = fakeServer(connectedState(1, "0.0.0", [changedSettingsFeature]));
    const source = createServerSource(fake.server);
    await flush();
    const quickReplies = { pi: false, codex: true };
    void source.updateSettings({ quickReplies, changed: { quickReplies: ["codex"] } });
    await flush();
    const request = fake.requests.find(({ method }) => method === "settings.update");
    expect(request?.params).toEqual({ quickReplies });
  });

  test.each([true, false])(
    "browser settings preserve false and send neither write to older servers, supported %s",
    async (known) => {
      const settings = settingsEntity(1);
      const { source, fake } = await liveSource({
        state: connectedState(1, "1", known ? ["agent-browser-access"] : []),
        entities: [
          { ...settings, data: { ...settings.data, agentBrowserAccess: false } } as Entity,
          {
            kind: "project",
            id: "p1",
            seq: 1,
            data: { name: "Shop", path: "/shop", ...(known && { agentBrowserAccess: false }) },
          },
        ],
      });
      expect(source.getState()?.settings?.agentBrowserAccess).toBe(known ? false : undefined);
      expect(source.getState()?.projects[0]?.agentBrowserAccess).toBe(known ? false : undefined);
      const changes = [
        source.updateSettings({ agentBrowserAccess: true }),
        source.setProjectChoices("p1", { agentBrowserAccess: null }),
      ];
      await flush();
      const calls = fake.requests.filter(
        (r) => r.method === "settings.update" || r.method === "projects.setChoices",
      );
      expect(calls.map((r) => r.params)).toEqual(
        known ? [{ agentBrowserAccess: true }, { project: "p1", agentBrowserAccess: null }] : [],
      );
      if (known) {
        fake.replyTo("settings.update", resultOf({}));
        fake.replyTo("projects.setChoices", resultOf({}));
      }
      for (const result of await Promise.all(changes)) expect(result.ok).toBe(known);
    },
  );

  test.each([true, false])(
    "title instructions in the directory and the two writes, supported %s",
    async (known) => {
      const { fake, source } = await liveSource({
        state: connectedState(1, "1", known ? [sessionTitleInstructionsFeature] : []),
        entities: [
          settingsEntity(1),
          {
            kind: "project",
            id: "p1",
            seq: 1,
            data: {
              name: "Atlas",
              path: "/atlas",
              ...(known && { titleInstructions: "Use German." }),
            },
          },
        ],
      });
      expect(source.getState()?.settings?.titleInstructions).toBe(known ? "" : undefined);
      expect(source.getState()?.projects[0]?.titleInstructions).toBe(
        known ? "Use German." : undefined,
      );
      const changes = [
        source.updateSettings({ titleInstructions: "Use uppercase." }),
        source.setProjectChoices("p1", { titleInstructions: "" }),
      ];
      await flush();
      const calls = fake.requests.filter(
        ({ method }) => method === "settings.update" || method === "projects.setChoices",
      );
      expect(calls.map(({ params }) => params)).toEqual(
        known
          ? [{ titleInstructions: "Use uppercase." }, { project: "p1", titleInstructions: "" }]
          : [],
      );
      if (known) {
        fake.replyTo("settings.update", resultOf({}));
        fake.replyTo("projects.setChoices", resultOf({}));
      }
      for (const result of await Promise.all(changes))
        expect(result).toMatchObject(
          known ? { ok: true } : { ok: false, failure: { code: "unsupported" } },
        );
    },
  );

  test("a folder agent changes only on servers that announce support", async () => {
    for (const supported of [true, false]) {
      const features = supported
        ? [projectChoicesFeature, folderAgentsFeature]
        : [projectChoicesFeature];
      const { fake, source } = await liveSource({
        state: connectedState(1, "0.0.0", features),
        entities: [
          {
            kind: "project",
            id: "p1",
            seq: 1,
            data: { name: "Map", path: "/map", agentOverrides: { agent: false } },
          },
        ],
      });
      const change = { agentOverride: { agent: "agent", enabled: null } };
      const answer = source.setProjectChoices("p1", change);
      await flush();
      if (supported) {
        expect(source.getState()?.projects[0]?.agentOverrides).toEqual({ agent: false });
        expect(
          fake.requests.find(({ method }) => method === "projects.setChoices")?.params,
        ).toEqual({ project: "p1", ...change });
        fake.replyTo("projects.setChoices", resultOf({}));
      } else expect(fake.waiting()).not.toContain("projects.setChoices");
      expect((await answer).ok).toBe(supported);
    }
  });

  test("a mark needs the new feature but the letter and reset also work on older connections", async () => {
    const mark = { kind: "symbol", name: "folder", color: 12 } as const;
    for (const supports of [false, true]) {
      const features = supports
        ? [projectChoicesFeature, folderCustomIconsFeature]
        : [projectChoicesFeature];
      const { fake, source } = await liveSource({ state: connectedState(1, "0.0.0", features) });
      const saved = { icon: "", folderMark: mark };
      if (!supports) {
        expect(await source.setProjectChoices("p1", saved)).toMatchObject({
          ok: false,
          failure: { code: "unsupported" },
        });
        expect(fake.waiting()).not.toContain("projects.setChoices");
      }
      for (const choice of [
        ...(supports ? [saved] : []),
        { icon: "logo.png" },
        { icon: "" },
        { icon: null, folderMark: null },
      ]) {
        const answer = source.setProjectChoices("p1", choice);
        await flush();
        expect(
          fake.requests.find(({ method }) => method === "projects.setChoices")?.params,
        ).toEqual({ project: "p1", ...choice });
        fake.replyTo("projects.setChoices", resultOf({}));
        expect(await answer).toEqual({ ok: true, value: undefined });
      }
    }
  });

  test("automatic updates cannot be enabled or reset on an older connection", async () => {
    const { fake, source } = await liveSource({ state: connectedState(1, "0.0.0", []) });
    for (const outcome of [
      source.updateSettings({ gitAutoPull: true }),
      source.setProjectChoices("p1", { gitAutoPull: null }),
    ])
      expect(await outcome).toMatchObject({ ok: false, failure: { code: "unsupported" } });
    expect(fake.waiting()).not.toContain("settings.update");
    expect(fake.waiting()).not.toContain("projects.setChoices");
  });

  test("how commits and pull requests are written is sent only to a server that has it", async () => {
    const gitText = { style: "custom", rules: "Start with TEA:" } as const;
    const values = { gitTextStyle: "custom", gitTextRules: "Start with TEA:" } as const;
    for (const known of [true, false]) {
      const features = known ? [gitTextRulesFeature] : [];
      const { fake, source } = await liveSource({
        state: connectedState(1, "0.0.0", features),
        entities: [
          {
            kind: "settings",
            id: settingsEntityId,
            seq: 1,
            data: {
              defaultPermissionMode: "ask",
              defaultProjectTrust: "ask",
              ...(known && { ...values, pullRequestTemplate: true }),
            },
          } as Entity,
        ],
      });
      expect(source.getState()?.settings?.gitTextRules).toBe(known ? "Start with TEA:" : undefined);
      const outcomes = [
        source.updateSettings({ pullRequestTemplate: false }),
        source.setProjectChoices("p1", { gitText }),
        source.updateSettings({ dropAgentCredit: true }),
      ];
      await flush();
      const sent = fake.requests
        .filter(({ method }) => method === "settings.update" || method === "projects.setChoices")
        .map(({ params }) => params);
      expect(sent).toEqual(
        known ? [{ pullRequestTemplate: false }, { project: "p1", gitText }] : [],
      );
      for (const outcome of known ? outcomes.slice(2) : outcomes)
        expect(await outcome).toMatchObject({ ok: false, failure: { code: "unsupported" } });
    }
  });

  test("model names require usage-pricing and ordinary prices still reach an older server", async () => {
    for (const modern of [true, false]) {
      const fake = fakeServer(
        connectedState(
          1,
          "0.0.0",
          modern ? [usagePricingFeature, changedSettingsFeature] : [changedSettingsFeature],
        ),
      );
      const source = createServerSource(fake.server);
      await flush();
      const prices = { priceOverrides: [], changed: { priceOverrides: ["/reef"] } };
      const names = {
        modelAliases: [{ agent: null, model: "reef", countAs: "bay" }],
        changed: { modelAliases: ["/reef"] },
      };
      void source.updateSettings(prices);
      void source.updateSettings(names);
      await flush();
      expect(
        fake.requests.filter((row) => row.method === "settings.update").map((row) => row.params),
      ).toEqual(modern ? [prices, names] : [prices]);
    }
  });

  test("what Usage may read is known and sent only with usage-choice", async () => {
    const usageSources = { pi: true };
    const change = { usageSources, changed: { usageSources: ["pi"] } };
    for (const features of [
      [changedSettingsFeature, usageChoiceFeature],
      [changedSettingsFeature],
    ]) {
      const fake = fakeServer(connectedState(1, "0.0.0", features));
      const source = createServerSource(fake.server);
      await flush();
      const known = features.includes(usageChoiceFeature);
      const outcomes = [source.updateSettings(change), source.usageSources()];
      await flush();
      const sent = ["settings.update", "usage.sources"].map(
        (method) => fake.requests.find((request) => request.method === method)?.params,
      );
      expect(sent).toEqual(known ? [change, {}] : [undefined, undefined]);
      if (!known)
        for (const outcome of await Promise.all(outcomes))
          expect(outcome).toMatchObject({ ok: false, failure: { code: "unsupported" } });
    }
  });

  test("starting passes the mode when there is one, and leaves it out when null", async () => {
    const withMode = await call((source) =>
      source.startSession({
        project: "p1",
        agent: "fake",
        text: "Hi",
        mode: "ask",
        model: null,
        thinkingLevel: null,
      }),
    );
    expect(withMode.fake.requests[0]!.params).toEqual({
      project: "p1",
      agent: "fake",
      mode: "ask",
    });
    const without = await call((source) =>
      source.startSession({
        project: "p1",
        agent: "fake",
        text: "Hi",
        mode: null,
        model: null,
        thinkingLevel: null,
      }),
    );
    expect(without.fake.requests[0]!.params).toEqual({ project: "p1", agent: "fake" });
  });

  test("listing agents gives each its modes, or null when the server does not say", async () => {
    const { fake, result } = await call((source) => source.listAgents());
    const modes = [{ mode: "ask", enforcedBy: "app" }];
    fake.reply({
      outcome: "result",
      connection: 1,
      result: {
        agents: [
          {
            id: "a",
            name: "A",
            state: "ready",
            version: null,
            message: null,
            permissionModes: modes,
          },
          { id: "b", name: "B", state: "ready", version: null, message: null },
        ],
      } as never,
    });
    const listed = await result;
    expect(listed.ok && listed.value.map((agent) => agent.modes)).toEqual([modes, null]);
  });
});

describe("the queue, models, compaction and the session's new fields", () => {
  async function call<T>(
    act: (source: Awaited<ReturnType<typeof connected>>["source"]) => Promise<T>,
  ) {
    const { fake, source } = await connected();
    fake.requests.length = 0;
    const result = act(source);
    return { fake, source, result };
  }
  const reply = (fake: Awaited<ReturnType<typeof connected>>["fake"], result: object = {}) =>
    fake.reply({ outcome: "result", connection: 1, result: result as never });
  const refuse = (
    fake: Awaited<ReturnType<typeof connected>>["fake"],
    code: string,
    message = "The server's own text.",
  ) => fake.reply({ outcome: "error", code, message });

  test("a session's plan comes from the directory, a state not known reading as to do", async () => {
    const { fake, source } = await connected();
    fake.subscribed(1, {
      epoch: "e1",
      seq: 2,
      reset: true,
      entities: [
        machine("forge", 1),
        sessionEntity("s1", 2, {
          plan: [
            { text: "Read the code", state: "done" },
            { text: "Wait for review", state: "blocked" },
          ],
        }),
        sessionEntity("s2", 3),
      ],
    });
    await flush();
    const [first, second] = source.getState()!.sessions;
    expect(first!.plan).toEqual([
      { text: "Read the code", state: "done" },
      { text: "Wait for review", state: "todo" },
    ]);
    expect(second).not.toHaveProperty("plan");
  });

  test("a session's queue, model, thinking level and context come from the directory", async () => {
    const { fake, source } = await connected();
    fake.subscribed(1, {
      epoch: "e1",
      seq: 2,
      reset: true,
      entities: [
        machine("forge", 1),
        sessionEntity("s1", 2, {
          queue: { count: 3, version: 7 },
          model: "fake-large",
          thinkingLevel: "high",
          context: { used: 84_000, limit: 200_000 },
        }),
        sessionEntity("s2", 3),
      ],
    });
    await flush();
    const [first, second] = source.getState()!.sessions;
    expect(first).toMatchObject({
      queue: { count: 3, version: 7 },
      model: "fake-large",
      thinkingLevel: "high",
      context: { used: 84_000, limit: 200_000 },
    });
    expect(second).toMatchObject({
      queue: { count: 0, version: 0 },
      model: null,
      thinkingLevel: null,
      context: null,
    });
  });

  test("a change of only the queue version reaches the listener", async () => {
    const { fake, source } = await connected();
    fake.subscribed(1, {
      epoch: "e1",
      seq: 1,
      reset: true,
      entities: [sessionEntity("s1", 1, { queue: { count: 1, version: 1 } })],
    });
    await flush();
    const listener = vi.fn();
    source.subscribe(listener);
    fake.changed(1, "e1", 1, 2, [sessionEntity("s1", 2, { queue: { count: 1, version: 2 } })]);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener.mock.calls[0]![0].sessions[0].queue).toEqual({ count: 1, version: 2 });
  });

  test("subagents and stopSubagent are independent capabilities", async () => {
    const { fake, result } = await call((source) => source.listAgents());
    const agents = ["subagents", "stopSubagent"].map((id) => ({
      id: id.toLowerCase(),
      name: id,
      state: "ready",
      version: null,
      message: null,
      capabilities: { steer: false, [id]: true },
    }));
    reply(fake, agentsListResultSchema.parse({ agents }));
    const listed = await result;
    expect(listed.ok && listed.value.map((agent) => agent.capabilities)).toEqual([
      { ...noCapabilities, subagents: true },
      { ...noCapabilities, stopSubagent: true },
    ]);
  });

  test("listing agents maps the capabilities, and an agent with none or a missing key has them false", async () => {
    const { fake, result } = await call((source) => source.listAgents());
    const base = { state: "ready", version: null, message: null };
    reply(
      fake,
      agentsListResultSchema.parse({
        agents: [
          {
            ...base,
            id: "a",
            name: "A",
            capabilities: {
              steer: true,
              models: true,
              compact: true,
              contextUsage: true,
              commands: true,
              images: true,
              files: true,
              limits: true,
              limitStop: true,
              spendReset: true,
              subagents: true,
              stopSubagent: true,
              sideChat: true,
              relayedServers: true,
              audio: true,
            },
          },
          { ...base, id: "b", name: "B", capabilities: { steer: true } },
          { ...base, id: "c", name: "C" },
        ],
      }),
    );
    const listed = await result;
    expect(listed.ok && listed.value.map((agent) => agent.capabilities)).toEqual([
      {
        steer: true,
        models: true,
        compact: true,
        contextUsage: true,
        commands: true,
        images: true,
        files: true,
        limits: true,
        limitStop: true,
        spendReset: true,
        subagents: true,
        stopSubagent: true,
        sideChat: true,
        relayedServers: true,
        audio: true,
      },
      {
        steer: true,
        models: false,
        compact: false,
        contextUsage: false,
        commands: false,
        images: false,
        files: false,
        limits: false,
        limitStop: false,
        spendReset: false,
        subagents: false,
        stopSubagent: false,
        sideChat: false,
        relayedServers: false,
        audio: false,
      },
      noCapabilities,
    ]);
  });

  test("the queue maps its entries, an unknown kind to unknown", async () => {
    const { fake, result } = await call((source) => source.queue("s1"));
    expect(fake.requests[0]).toMatchObject({ method: "sessions.queue", params: { session: "s1" } });
    reply(fake, {
      entries: [
        {
          id: "q1",
          kind: "follow-up",
          text: "One",
          at: 10,
          revision: 3,
          held: true,
          reused: ["a"],
        },
        { id: "q2", kind: "steer", text: "Two", at: 20 },
        { id: "q3", kind: "a-kind-from-later", text: "Three", at: 30 },
      ],
    });
    expect(await result).toEqual({
      ok: true,
      value: [
        {
          id: "q1",
          kind: "follow-up",
          text: "One",
          at: 10,
          revision: 3,
          held: true,
          reused: ["a"],
        },
        { id: "q2", kind: "steer", text: "Two", at: 20 },
        { id: "q3", kind: "unknown", text: "Three", at: 30 },
      ],
    });
  });

  test("editQueued sends the revision opened for editing", async () => {
    const { fake, result } = await call((source) => source.editQueued("s1", "q1", "mine", [], 3));
    expect(fake.requests[0]).toMatchObject({
      method: "sessions.editQueued",
      params: { session: "s1", entry: "q1", text: "mine", revision: 3 },
    });
    reply(fake);
    expect(await result).toEqual({ ok: true, value: undefined });
  });

  test.each(["unqueue", "sendQueued"] as const)(
    "%s passes even revision zero to servers that check it",
    async (method) => {
      for (const features of [[], [queueActionRevisionsFeature]]) {
        const { fake, source } = await connected(features);
        fake.requests.length = 0;
        const result = source[method]("s1", "q1", 0);
        expect(fake.requests[0]?.params).toStrictEqual({
          session: "s1",
          entry: "q1",
          ...(features.length && { revision: 0 }),
        });
        reply(fake);
        expect(await result).toEqual({ ok: true, value: undefined });
      }
    },
  );

  test("unqueue calls sessions.unqueue with the entry", async () => {
    const { fake, result } = await call((source) => source.unqueue("s1", "q1"));
    expect(fake.requests[0]).toMatchObject({
      method: "sessions.unqueue",
      params: { session: "s1", entry: "q1" },
    });
    reply(fake);
    expect(await result).toEqual({ ok: true, value: undefined });
  });

  test.each([
    ["moveQueued", { before: "q2" }],
    ["sendQueued", {}],
    ["restoreQueued", {}],
  ] as const)("%s calls the method of its name with the entry", async (name, rest) => {
    const { fake, result } = await call((source) =>
      name === "moveQueued" ? source.moveQueued("s1", "q1", "q2") : source[name]("s1", "q1"),
    );
    expect(fake.requests[0]).toMatchObject({
      method: `sessions.${name}`,
      params: { session: "s1", entry: "q1", ...rest },
    });
    reply(fake);
    expect(await result).toEqual({ ok: true, value: undefined });
  });

  test("unqueue of an entry the server no longer holds says that it is not waiting", async () => {
    const { fake, source } = await connected();
    fake.subscribed(1, { epoch: "e1", seq: 1, reset: true, entities: [sessionEntity("s1", 1)] });
    await flush();
    const result = source.unqueue("s1", "q1");
    refuse(fake, "not_found", "The session has no queued message with the id q1");
    expect(await result).toEqual({
      ok: false,
      failure: { code: "not_found", message: leftQueueText },
    });
  });

  test("unqueue in a session the directory does not hold keeps the server's text", async () => {
    const { fake, result } = await call((source) => source.unqueue("s9", "q1"));
    refuse(fake, "not_found", "No session has the id s9");
    expect(await result).toEqual({
      ok: false,
      failure: { code: "not_found", message: "No session has the id s9" },
    });
  });

  test.each([
    ["queue_full", queueFullText],
    ["already_sent", alreadySentText],
    ["unsupported", unsupportedText],
  ])("a %s error carries the app's text and the server's code", async (code, text) => {
    for (const act of [
      (source: ReturnType<typeof createServerSource>) => source.send("s1", "Hi", "queue"),
      (source: ReturnType<typeof createServerSource>) => source.unqueue("s1", "q1"),
      (source: ReturnType<typeof createServerSource>) => source.compact("s1"),
    ]) {
      const { fake, result } = await call(act);
      refuse(fake, code);
      expect(await result).toEqual({ ok: false, failure: { code, message: text } });
    }
  });

  test("ACP downloads wait for transfer, inspection and cleanup", async () => {
    const { fake } = await call((source) =>
      source.changeAcp({
        action: "download",
        key: "pebble",
        version: "1.2.3",
        requestId: "attempt",
      }),
    );
    expect(fake.requests[0]).toMatchObject({
      method: "agents.acp",
      options: { timeoutMs: 600_000 },
    });
  });

  test("ACP changes allow time for inspection and cleanup", async () => {
    const { fake } = await call((source) =>
      source.changeAcp({ action: "signIn", id: "pebble", method: "login" }),
    );
    expect(fake.requests[0]).toMatchObject({
      method: "agents.acp",
      options: { timeoutMs: 150_000 },
    });
  });

  test("listing models says how old a kept list may be, when it matters", async () => {
    for (const refresh of ["recent", "now"] as const) {
      const { fake } = await call((source) => source.listModels("fake", refresh));
      expect(fake.requests[0]).toMatchObject({
        method: "agents.models",
        params: { agent: "fake", refresh },
      });
    }
  });

  test("listing models maps each model, with whether it hears recordings, with the slow-call timeout", async () => {
    const { fake, result } = await call((source) => source.listModels("fake"));
    expect(fake.requests[0]).toMatchObject({
      method: "agents.models",
      params: { agent: "fake" },
      options: { timeoutMs: modelCallTimeoutMs },
    });
    reply(fake, {
      models: [
        {
          id: "fake-small",
          name: "Fake small",
          description: null,
          default: false,
          thinkingLevels: [],
          defaultThinkingLevel: null,
        },
        {
          id: "fake-large",
          name: "Fake large",
          description: "The larger one",
          provider: "Fake cloud",
          default: true,
          thinkingLevels: [
            { id: "low", name: "Low" },
            { id: "high", name: "High" },
          ],
          defaultThinkingLevel: "low",
          audio: true,
        },
      ],
    });
    expect(await result).toEqual({
      ok: true,
      value: [
        { id: "fake-small", name: "Fake small", description: null, isDefault: false, levels: [] },
        {
          id: "fake-large",
          name: "Fake large",
          description: "The larger one",
          provider: "Fake cloud",
          isDefault: true,
          levels: [
            { id: "low", name: "Low" },
            { id: "high", name: "High" },
          ],
          defaultLevel: "low",
          audio: true,
        },
      ],
    });
  });

  test("a recording uploads asked for as audio, and reading one gives back its bytes", async () => {
    const attachment = {
      id: "r1",
      kind: "audio",
      name: "Recording.wav",
      size: 3,
      mediaType: "audio/wav",
      durationMs: 1000,
    };
    const bytes = Uint8Array.of(1, 2, 3);
    const signal = new AbortController().signal;
    const { fake, source } = await connected();
    fake.upload.mockResolvedValueOnce(resultOf({ attachment }));
    expect(await source.uploadRecording("Recording.wav", bytes, signal)).toEqual({
      ok: true,
      value: attachment,
    });
    expect(fake.upload).toHaveBeenCalledWith(
      { name: "Recording.wav", size: 3, audio: true },
      bytes,
      signal,
    );

    const read = await call((source) => source.readRecording("r1"));
    expect(read.fake.requests[0]).toMatchObject({
      method: "attachments.read",
      params: { id: "r1" },
    });
    reply(read.fake, { mediaType: "audio/wav", data: "AQID" });
    expect(await read.result).toEqual({ ok: true, value: Uint8Array.of(1, 2, 3) });
  });

  test("a picture is read page by page, each after the one before", async () => {
    const { fake, result } = await call((source) =>
      source.readPicture("s1", { kind: "sent", item: "i1", id: "p1" }),
    );
    const source = { kind: "sent", session: "s1", item: "i1", attachment: "p1" };
    expect(fake.requests[0]).toMatchObject({ method: "images.read", params: { source } });
    const page = { mediaType: "image/png", version: "v", size: 4 };
    reply(fake, { ...page, data: btoa("ab"), next: 2 });
    await flush();
    expect(fake.requests.at(-1)!.params).toEqual({ source, after: { version: "v", offset: 2 } });
    reply(fake, { ...page, data: btoa("cd"), next: null });
    expect(await result).toEqual({ ok: true, value: `data:image/png;base64,${btoa("abcd")}` });
    const named = await call((source) =>
      source.readPicture("s1", { kind: "reply", item: "i2", id: "out/map.png" }),
    );
    expect(named.fake.requests[0]!.params).toEqual({
      source: { kind: "reply", session: "s1", item: "i2", address: "out/map.png" },
      svg: true,
    });
    const file = await call((source) =>
      source.readPicture("s1", { kind: "file", item: "v1", id: "public/map.png" }),
    );
    expect(file.fake.requests[0]!.params).toEqual({
      source: { kind: "file", session: "s1", path: "public/map.png", version: "v1" },
    });
    const drawing = await call((source) =>
      source.readPicture("s1", { kind: "file", item: "v2", id: "map.SVG" }),
    );
    expect(drawing.fake.requests[0]!.params).toEqual({
      source: { kind: "file", session: "s1", path: "map.SVG", version: "v2" },
      svg: true,
    });
    const cut = await call((source) =>
      source.readPicture("s1", { kind: "sent", item: "i1", id: "p1" }),
    );
    refuse(cut.fake, "changed", "The picture changed while it was read.");
    expect(await cut.result).toMatchObject({ ok: false, failure: { code: "changed" } });
  });

  test("a name waits for the title queue and keeps the writer's reason for a failure", async () => {
    const { fake, result } = await call((source) => source.suggestName("s1", "Before"));
    expect(fake.requests[0]).toMatchObject({
      method: "sessions.suggestName",
      params: { session: "s1", title: "Before" },
      options: { timeoutMs: 135_000 },
    });
    const message = "The title writer did not answer.";
    refuse(fake, "agent_unavailable", message);
    expect(await result).toEqual({ ok: false, failure: { code: "agent_unavailable", message } });
  });

  test("a connection without ACP offers cannot silently drop a selected mode", async () => {
    const { source, fake } = await liveSource();
    const options = [{ id: "mode", value: "plan" }];
    expect(
      await source.setModel("s1", null, null, undefined, undefined, undefined, options),
    ).toMatchObject({
      ok: false,
      failure: { code: "unsupported" },
    });
    expect(fake.requests.some((item) => item.method === "sessions.setModel")).toBe(false);
    const current = await liveSource({ state: connectedState(1, "1", ["acp-offers"]) });
    const pending = current.source.setModel(
      "s1",
      null,
      null,
      undefined,
      undefined,
      undefined,
      options,
    );
    expect(
      current.fake.requests.find((item) => item.method === "sessions.setModel")?.params,
    ).toMatchObject({ acpOptions: options });
    reply(current.fake);
    expect(await pending).toMatchObject({ ok: true });
  });

  test("set model sends both values, null for a default, with the slow-call timeout", async () => {
    const chosen = await call((source) => source.setModel("s1", "fake-large", "high"));
    expect(chosen.fake.requests[0]).toMatchObject({
      method: "sessions.setModel",
      params: { session: "s1", model: "fake-large", thinkingLevel: "high" },
      options: { timeoutMs: modelCallTimeoutMs },
    });
    reply(chosen.fake);
    expect(await chosen.result).toEqual({ ok: true, value: undefined });
    const unset = await call((source) => source.setModel("s1", null, null));
    expect(unset.fake.requests[0]!.params).toEqual({
      session: "s1",
      model: null,
      thinkingLevel: null,
    });
  });

  test("compact calls sessions.compact with the default timeout", async () => {
    const { fake, result } = await call((source) => source.compact("s1"));
    expect(fake.requests[0]).toMatchObject({
      method: "sessions.compact",
      params: { session: "s1" },
    });
    expect(fake.requests[0]!.options).toBeUndefined();
    reply(fake);
    expect(await result).toEqual({ ok: true, value: undefined });
  });

  test("starting passes the model and the level, and leaves each out when null", async () => {
    const both = await call((source) =>
      source.startSession({
        project: "p1",
        agent: "fake",
        text: "Hi",
        mode: "ask",
        model: "fake-large",
        thinkingLevel: "high",
      }),
    );
    expect(both.fake.requests[0]).toMatchObject({
      method: "sessions.start",
      params: {
        project: "p1",
        agent: "fake",
        mode: "ask",
        model: "fake-large",
        thinkingLevel: "high",
      },
      options: { timeoutMs: modelCallTimeoutMs },
    });
    const modelOnly = await call((source) =>
      source.startSession({
        project: "p1",
        agent: "fake",
        text: "Hi",
        mode: null,
        model: "fake-small",
        thinkingLevel: null,
      }),
    );
    expect(modelOnly.fake.requests[0]!.params).toEqual({
      project: "p1",
      agent: "fake",
      model: "fake-small",
    });
    const neither = await call((source) =>
      source.startSession({
        project: "p1",
        agent: "fake",
        text: "Hi",
        mode: null,
        model: null,
        thinkingLevel: null,
      }),
    );
    expect(neither.fake.requests[0]!.params).toEqual({ project: "p1", agent: "fake" });
    expect(neither.fake.requests[0]!.options).toBeUndefined();
  });
});

describe("choosing the source", () => {
  test("uses the server source with a valid server part, and the mock source without one", () => {
    const mock = vi.fn(() => createMockSource({ ...emptyState }));
    const server = chooseSource({ server: fakeServer().server }, mock);
    expect(server.getConnection().source).toBe("server");
    expect(mock).not.toHaveBeenCalled();
    const sample = chooseSource({}, mock);
    expect(sample.getConnection()).toEqual({ source: "sample" });
    expect(mock).toHaveBeenCalledOnce();
  });
});

test.each([false, true])(
  "Send now requests a quick reply only from a server offering it (%s)",
  async (enabled) => {
    const { fake, source } = await connected(enabled ? ["quick-replies"] : []);
    fake.requests.length = 0;
    const extra = enabled ? { quickReply: true } : {};
    const sent = source.send("s1", "Hello", "steer");
    expect(fake.requests[0]?.params).toEqual({
      session: "s1",
      text: "Hello",
      delivery: "steer",
      ...extra,
    });
    fake.reply({ outcome: "result", connection: 1, result: {} });
    await sent;
    const queued = source.sendQueued("s1", "q1");
    expect(fake.requests[0]?.params).toEqual({ session: "s1", entry: "q1", ...extra });
    fake.reply({ outcome: "result", connection: 1, result: {} });
    await queued;
  },
);

test("sends only one comparison request to a server that announced it", async () => {
  const request = {
    key: "04831db0-66b1-4cb9-9ba0-5e89fe772901",
    project: "p1",
    base: { kind: "current" as const },
    text: "Read",
    choices: ["one", "two"].map((model) => ({ agent: "fake", model })),
  };
  const older = await liveSource({ state: connectedState(1, "1", []) });
  expect((await older.source.startComparison(request)).ok).toBe(false);
  expect(older.fake.waiting()).not.toContain("sessions.startComparison");
  const { source, fake } = await liveSource({
    state: connectedState(1, "1", ["model-comparison"]),
  });
  const answer = source.startComparison(request);
  expect(fake.requests.at(-1)).toMatchObject({
    method: "sessions.startComparison",
    params: request,
  });
  const result = {
    results: [
      { state: "started", session: "one" },
      { state: "started", session: "two" },
    ],
  };
  fake.replyTo("sessions.startComparison", resultOf(result));
  expect(await answer).toEqual({ ok: true, value: result });
  expect(fake.waiting()).not.toContain("sessions.send");
});

test("temporary values travel only in a keyed immediate send on a supporting connection", async () => {
  const key = "80bc97bd-fa23-4e55-a004-42237331e603";
  const secrets = [{ name: "TOKEN", value: "made up value" }];
  for (const supported of [false, true]) {
    const { fake, source } = await liveSource({
      state: connectedState(1, "0.0.0", supported ? ["message-secrets"] : []),
    });
    fake.requests.length = 0;
    const send = (delivery: "start" | "queue") =>
      source.send(
        "s1",
        "use 🔒TOKEN",
        delivery,
        undefined,
        undefined,
        key,
        undefined,
        undefined,
        undefined,
        secrets,
      );
    expect((await send("queue")).ok).toBe(false);
    expect(fake.requests).toHaveLength(0);
    const sent = send("start");
    if (supported) {
      expect(fake.requests).toMatchObject([
        {
          method: "sessions.sendWithSecrets",
          params: { session: "s1", key, text: "use 🔒TOKEN", secrets },
        },
      ]);
      fake.replyTo("sessions.sendWithSecrets", resultOf({}));
    } else expect(fake.requests).toHaveLength(0);
    expect((await sent).ok).toBe(supported);
  }
});
