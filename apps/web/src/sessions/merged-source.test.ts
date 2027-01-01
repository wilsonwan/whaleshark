import { forgeSignInFeature, untilWoken, timelineItemSchema } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { deferred } from "../test/agents";
import { createMachinesStore } from "../machines/store";
import {
  fakeMachines,
  forgeId,
  anvilId,
  localSummary,
  sshSummary,
  sshState,
} from "../test/machines";
import {
  agent,
  archivedEntity,
  connectedState,
  fakeServer,
  result,
  sessionEntity,
  type FakeServer,
} from "../test/server";
import { project, session } from "../test/sessions";
import { defaultMachine } from "./default-machine";
import { mergedSource } from "./merged-source";
import { createMockSource } from "./mock";
import { arrange, type Session } from "./model";
import { failed, ok, appFailures, type Outcome } from "./project-actions";
import { missingMachine, splitId } from "./whole-id";

const raw = "same/id",
  key = forgeId + "/" + raw;
const local = localSummary(),
  remote = sshSummary(forgeId, "Forge");
const tick = () => vi.advanceTimersByTimeAsync(1);
const clean: Array<() => void> = [];
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const stop of clean.splice(0)) stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function summaries(count: number) {
  return [
    local,
    ...Array.from({ length: count - 1 }, (_, i) =>
      sshSummary(i === 0 ? forgeId : i.toString(16).padStart(12, "0"), "Build " + i),
    ),
  ];
}

async function mock(count = 2, size = 1) {
  const rows = summaries(count);
  const machines = fakeMachines(rows);
  const store = createMachinesStore(machines.part);
  const parts = rows.map(() =>
    createMockSource({
      projects: [project("p1")],
      sessions: Array.from({ length: size }, (_, i) => session(i ? String(i) : raw)),
    }),
  );
  const source = mergedSource(store, (row) => parts[rows.indexOf(row)]!);
  clean.push(store.start(), source.close);
  await tick();
  return { source, parts, rows, machines };
}

test("moving a session checks both folders on its computer and translates its new private id", async () => {
  const { source, parts } = await mock();
  const localMove = vi.spyOn(parts[0]!, "moveToFolder");
  const move = vi.spyOn(parts[1]!, "moveToFolder").mockResolvedValue(ok("fresh"));
  const owner = source.forMachine(forgeId);
  const here = forgeId + "/p1";
  const next = forgeId + "/p2";
  for (const [old, destination] of [
    ["local/p1", next],
    [here, "local/p2"],
    [here, "p2"],
    [here, "local/no-folder"],
  ] as const)
    expect(await owner.moveToFolder(key, old, destination)).toEqual(failed(missingMachine));
  expect(move).not.toHaveBeenCalled();
  await owner.moveToFolder(key, here, next);
  expect(move).toHaveBeenCalledExactlyOnceWith(raw, "p1", "p2");
  expect(await owner.moveToFolder(key, here, "no-folder")).toEqual(ok(forgeId + "/fresh"));
  expect(move).toHaveBeenLastCalledWith(raw, "p1", "no-folder");
  expect(localMove).not.toHaveBeenCalled();
});

test("a side chat and its parent keep their computer when they appear in suggestions", async () => {
  const { source, parts } = await mock();
  const find = vi
    .spyOn(parts[1]!, "findChats")
    .mockResolvedValue(ok({ chats: [{ id: "aside", session: raw, title: "Tea?" }] }));
  expect(await source.forMachine(forgeId).findChats("tea")).toEqual(
    ok({ chats: [{ id: forgeId + "/aside", session: key, title: "Tea?" }] }),
  );
  expect(find).toHaveBeenCalledExactlyOnceWith("tea");
});

test("a missing folder and the session leaving it must belong to the same computer", async () => {
  const { source, parts } = await mock();
  const localMove = vi.spyOn(parts[0]!, "continueWithoutFolder");
  const move = vi.spyOn(parts[1]!, "continueWithoutFolder").mockResolvedValue(ok("fresh"));
  const owner = source.forMachine(forgeId);
  expect(await owner.continueWithoutFolder(key, "local/p1")).toEqual(failed(missingMachine));
  expect(move).not.toHaveBeenCalled();
  expect(await owner.continueWithoutFolder(key, forgeId + "/p1")).toEqual(ok(forgeId + "/fresh"));
  expect(move).toHaveBeenCalledExactlyOnceWith(raw, "p1");
  expect(localMove).not.toHaveBeenCalled();
});

test("a permanent deletion names the computer that held the session", async () => {
  const { source, parts } = await mock();
  const changed = vi.fn();
  clean.push(source.subscribe(changed));
  await parts[1]!.archive(raw);
  await tick();
  const revision = source.getState()!.archived.searchRevision;
  await parts[1]!.deleteSession(raw);
  await tick();
  expect(source.getState()!.archived.searchRevision).not.toBe(revision);
  expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ deletedSessions: [key] }));
  expect(parts[0]!.getState()?.sessions[0]?.id).toBe(raw);
});

test("whole ids allow opaque suffixes, reject malformed and mixed targets and never use the filter to guess", async () => {
  const { source, parts } = await mock();
  expect(splitId("zzzzzzzzzzzz/s")).toBeUndefined();
  expect(splitId("other/s")).toBeUndefined();
  expect(await source.forMachine("local").pin(key)).toEqual(failed(missingMachine));
  const suffix = "/" + "🐋".repeat(199);
  expect(splitId(forgeId + "/" + suffix)).toEqual({ machine: forgeId, id: suffix });
  const pin = vi.spyOn(parts[1]!, "pin");
  for (const id of [
    raw,
    forgeId + "/",
    forgeId.toUpperCase() + "/s",
    "locals/1",
    forgeId + "/" + suffix + "!",
    anvilId + "/s",
  ]) {
    expect(await source.pin(id)).toEqual(failed(missingMachine));
    await expect(source.fetchTimeline(id)).rejects.toThrow(missingMachine);
    source.subscribeTimeline(id, { item: vi.fn(), reload: vi.fn() })();
  }
  expect(pin).not.toHaveBeenCalled();
  await source.pin(forgeId + "/" + suffix);
  expect(pin).toHaveBeenCalledWith(suffix);
  expect(await source.findFiles({ session: key, project: "local/p1" } as never, "q")).toEqual(
    failed(missingMachine),
  );
  expect(await source.listAgents(anvilId)).toEqual(failed(missingMachine));
  const a = vi.spyOn(parts[0]!, "retain"),
    b = vi.spyOn(parts[1]!, "retain");
  source.retain([key, anvilId + "/s", "broken", "local/1"]);
  expect(a).toHaveBeenCalledWith(["1"]);
  expect(b).toHaveBeenCalledWith([raw]);
  source.retain([]);
  expect(b).toHaveBeenLastCalledWith([]);
});

test("only the owner restarts its agent, even with the same session ID elsewhere", async () => {
  const { source, parts } = await mock();
  const localRestart = vi.spyOn(parts[0]!, "restartAgent");
  const remoteRestart = vi.spyOn(parts[1]!, "restartAgent");
  expect(await source.forMachine("local").restartAgent(key)).toEqual(failed(missingMachine));
  expect(await source.forMachine(forgeId).restartAgent(key)).toEqual(ok(undefined));
  expect(remoteRestart).toHaveBeenCalledExactlyOnceWith(raw);
  expect(localRestart).not.toHaveBeenCalled();
});

test("previews use the selected computer and an exemption only changes its own conversation", async () => {
  const { source, parts } = await mock();
  const local = vi.spyOn(parts[0]!, "previewArchive");
  const remote = vi.spyOn(parts[1]!, "previewArchive").mockResolvedValue(ok(3));
  const proposal = { archiveInactive: true, archiveIdleDays: 1, archiveKeepPullRequests: true };
  const owner = source.forMachine(forgeId);
  expect(await owner.previewArchive(proposal)).toEqual(ok(3));
  expect(remote).toHaveBeenCalledExactlyOnceWith(proposal);
  expect(local).not.toHaveBeenCalled();
  expect(await owner.setAutoArchive(key, true)).toEqual(ok(undefined));
  await tick();
  expect(source.getState()!.sessions.find((row) => row.id === key)?.neverAutoArchive).toBe(true);
  expect(parts[0]!.getState()!.sessions[0]!.neverAutoArchive).toBeFalsy();
});

test("manual snooze and wake affect only the computer that owns the row", async () => {
  const { source, parts } = await mock();
  const owner = source.forMachine(forgeId);
  expect(await owner.snooze(key, untilWoken)).toEqual(ok(undefined));
  await tick();
  expect(parts[1]!.getState()!.sessions[0]!.snoozedUntil).toBe(untilWoken);
  expect(parts[0]!.getState()!.sessions[0]!.snoozedUntil).toBeNull();
  expect(source.getState()!.sessions.find((row) => row.id === key)?.snoozedUntil).toBe(untilWoken);
  expect(await owner.wake(key)).toEqual(ok(undefined));
  expect(parts[1]!.getState()!.sessions[0]!.snoozedUntil).toBeNull();
});

test("all session and project calls strip only the owning prefix", async () => {
  const { source, parts } = await mock();
  const methods = {
    pin: [],
    unpin: [],
    rename: ["title"],
    suggestName: ["title"],
    snooze: [999],
    wake: [],
    archive: [],
    privateFiles: [],
    deleteSession: [true],
    unarchive: [],
    markRead: [],
    markUnread: [],
    markSeen: [],
    switchAgent: ["another"],
    restartAgent: [],
    listCommands: [],
    listBases: [],
    setWorktreeSettings: [{}],
    worktreeDetails: [],
    cleanupSetup: [],
    setupAfterCleanup: ["cleanup"],
    worktreeSetup: [],
    retryWorktreeSetup: ["attempt"],
    cancelWorktreeSetup: ["attempt"],
    readTerminal: ["terminal"],
    checkWorktree: [],
    removeWorktree: ["snapshot", true],
    send: ["hello", "queue", ["file"]],
    queue: [],
    unqueue: ["entry", 2],
    editQueued: ["entry", "text", ["file"]],
    moveQueued: ["entry", null],
    sendQueued: ["entry", 2],
    restoreQueued: ["entry"],
    setModel: ["model", null],
    compact: [],
    stop: [],
    stopSubagent: ["local/run"],
    answer: ["request", { kind: "secret", value: "test-only" }],
    requestDetails: ["request"],
    setMode: ["default"],
    listPages: [],
    renameProject: ["project"],
    setProjectTrust: ["ask"],
    setProjectChoices: [{ startMode: "ask" }],
    listProjectIcons: [],
  };
  for (const name of Object.keys(methods) as (keyof typeof methods)[]) {
    const localCall = vi.spyOn(parts[0]!, name);
    const remoteCall = vi
      .spyOn(parts[1]!, name as "pin")
      .mockResolvedValue({ ok: false, failure: { message: name } });
    const invoke = source[name] as (key: string, ...args: unknown[]) => Promise<unknown>;
    expect(await invoke(key, ...methods[name])).toEqual(failed(name));
    expect(remoteCall).toHaveBeenCalledExactlyOnceWith(raw, ...methods[name]);
    expect(localCall).not.toHaveBeenCalled();
  }
  const target = parts[1]!;
  const find = vi.spyOn(target, "findFiles");
  await source.findFiles({ session: key }, "q");
  await source.findFiles({ project: key }, "p");
  expect(find.mock.calls).toEqual([
    [{ session: raw }, "q"],
    [{ project: raw }, "p"],
  ]);
  const skills = vi.spyOn(target, "listSkills");
  await source.listSkills("codex", { session: key });
  await source.listSkills("codex", { project: key });
  expect(skills.mock.calls).toEqual([
    ["codex", { session: raw }],
    ["codex", { project: raw }],
  ]);
  const read = vi.spyOn(target, "readSkill");
  await source.readSkill("pi", { session: key }, "skill:review");
  await source.readSkill("pi", { project: key }, "skill:notes");
  expect(read.mock.calls).toEqual([
    ["pi", { session: raw }, "skill:review"],
    ["pi", { project: raw }, "skill:notes"],
  ]);
  const copied = { files: 2, bytes: 1, limit: null, skipped: [], skippedCount: 0 };
  const start = vi.spyOn(target, "startSession");
  const request = {
    project: key,
    agent: "fake",
    mode: null,
    model: null,
    thinkingLevel: null,
    text: "go",
    attachments: ["file"],
  };
  for (const outcome of ["started", "not-sent"] as const) {
    const response = { outcome, session: raw, copied, failure: { message: "Stopped" } };
    start.mockResolvedValueOnce(response);
    expect(await source.startSession(request)).toEqual({ ...response, session: key });
    expect(start).toHaveBeenLastCalledWith({ ...request, project: raw });
  }
  expect(await source.startSession({ ...request, project: raw })).toEqual({
    outcome: "not-started",
    failure: { message: missingMachine },
  });
  start.mockResolvedValueOnce({ outcome: "started", session: raw });
  expect(await source.startSession({ ...request, project: forgeId + "/no-folder" })).toEqual({
    outcome: "started",
    session: key,
  });
  expect(start).toHaveBeenLastCalledWith({ ...request, project: "no-folder" });
  const promote = vi
    .spyOn(target, "createProject")
    .mockResolvedValue(ok({ project: project(raw), noCommit: { reason: "identity" } }));
  expect(await source.createProject(forgeId, { session: key, name: "Notes" })).toMatchObject({
    value: { project: { machine: forgeId, id: key }, noCommit: { reason: "identity" } },
  });
  expect(promote).toHaveBeenCalledExactlyOnceWith({ session: raw, name: "Notes" });
  expect((await source.createProject(forgeId, { session: "local/" + raw, name: "Notes" })).ok).toBe(
    false,
  );
  expect(promote).toHaveBeenCalledTimes(1);
  vi.spyOn(target, "addProject").mockResolvedValue(ok(project(raw)));
  expect(await source.addProject(forgeId, "/a")).toMatchObject({
    value: { machine: forgeId, id: key },
  });
});

test("one visible frame publishes a burst and reuses all unchanged rows across 8,000 sessions", async () => {
  const { source, parts } = await mock(4, 2000);
  const before = source.getState()!;
  expect(before.sessions).toHaveLength(8000);
  expect(before.sessions[2000]).toMatchObject({
    id: key,
    project: forgeId + "/p1",
    machine: forgeId,
  });
  const paint = vi.fn();
  vi.stubGlobal("requestAnimationFrame", paint.mockReturnValue(1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const changed = vi.fn();
  source.subscribe(changed);
  for (const part of parts.slice(0, 3)) part.put({ sessions: [session(raw, { title: "edited" })] });
  expect(source.getState()).toBe(before);
  expect(paint).toHaveBeenCalledTimes(1);
  paint.mock.calls[0]![0]();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(changed.mock.calls[0]![0].sessions).toHaveLength(3);
  const after = source.getState()!;
  expect(after.sessions.filter((s, i) => s !== before.sessions[i])).toHaveLength(3);
  expect(after.projects[1]).toBe(before.projects[1]);
  expect(after.sessions[6000]).toBe(before.sessions[6000]);
});

test("a session change keeps every machine row that did not change", async () => {
  const { source, parts } = await mock(3);
  const before = source.getState()!;
  parts[1]!.put({ sessions: [session(raw, { title: "edited" })] });
  await tick();
  await vi.advanceTimersByTimeAsync(100);
  const after = source.getState()!;
  expect(after).not.toBe(before);
  expect(after.machines).toHaveLength(3);
  after.machines.forEach((machine, i) => expect(machine).toBe(before.machines[i]));
});

test("33 directories share a deterministic tie order and progress without painting", async () => {
  const { source, rows, parts } = await mock(33);
  const ids = arrange(source.getState()!.sessions, 0).sessions.map((s) => s.id);
  expect(ids).toEqual(rows.map((row) => row.id + "/" + raw).sort());
  expect(source.getState()!.machines.map((m) => m.id)).toEqual(rows.map((r) => r.id));
  const paint = vi.fn();
  vi.stubGlobal("requestAnimationFrame", paint);
  vi.stubGlobal("document", { hidden: true });
  parts[0]!.put({ sessions: [session(raw, { title: "hidden" })] });
  await tick();
  expect(paint).not.toHaveBeenCalled();
  expect(source.getState()!.sessions[0]!.title).toBe("hidden");
});

const connected = (id: string, n = 1) => connectedState(n, "1", [], id);
function directory(fake: FakeServer, epoch: string, connection = 1, id = raw, count?: number) {
  fake.subscribed(connection, {
    reset: true,
    epoch,
    seq: 1,
    entities: [
      {
        kind: "machine",
        id: "same-server",
        seq: 1,
        data: { name: "server", archivedSessions: count },
      },
      sessionEntity(id, 1),
    ],
  });
  fake.replyTo("agents.list", result({ agents: [agent("fake", "Fake")] }, connection));
}
async function live(rows = [local, remote]) {
  const machines = fakeMachines(rows);
  const store = createMachinesStore(machines.part);
  const fakes = rows.map((row) => fakeServer(connected(row.id)));
  const server = vi.fn((id: string) => fakes[rows.findIndex((row) => row.id === id)]!.server);
  machines.part.server = server;
  const source = mergedSource(store);
  clean.push(store.start(), source.close);
  await tick();
  fakes.forEach((fake, i) => {
    if (rows[i]!.active) directory(fake, "e" + i, 1, raw, i + 1);
  });
  await tick();
  return { source, machines, server, fakes, a: fakes[0]!, b: fakes[1]! };
}

test("each directory resumes its own cursor, resyncs gaps, and keeps stale rows on a drop or old server", async () => {
  const { source, a, b } = await live();
  const state = () => source.getState()!;
  const first = state().sessions[0];
  b.changed(1, "e1", 1, 2, [sessionEntity(raw, 2, { title: "new" })]);
  b.changed(1, "e1", 1, 2, [sessionEntity(raw, 2, { title: "repeat" })]);
  b.changed(1, "e1", 3, 4);
  expect(b.requests[0]?.params).toEqual({ cursor: { epoch: "e1", seq: 2 } });
  expect(a.requests).toHaveLength(0);
  b.subscribed(1, { reset: false, seq: 4, epoch: "e1", entities: [] });
  await tick();
  const stale = state().sessions[1];
  expect(stale?.title).toBe("new");
  const pending = source.pin(key);
  b.setState(sshState(forgeId, { state: "unavailable", connectedBefore: true }));
  expect(await pending).toEqual(failed(appFailures.connection_lost));
  expect(await source.markRead(key)).toEqual(failed(appFailures.not_connected));
  expect(b.waiting()).toEqual(["sessions.pin"]);
  await tick();
  expect(state().sessions[1]).toBe(stale);
  b.setState(connected(forgeId, 2));
  expect(b.requests.find((r) => r.method === "directory.subscribe")?.params).toEqual({
    cursor: { epoch: "e1", seq: 4 },
  });
  b.replyTo("directory.subscribe", { outcome: "error", code: "unknown_method", message: "Old" });
  await tick();
  expect(state().machines[1]?.connection).toMatchObject({ tooOld: true, live: false });
  expect(state().sessions[1]).toBe(stale);
  b.setState(connected(forgeId, 3));
  directory(b, "restart", 3, "replacement");
  await tick();
  expect(state().sessions[0]).toBe(first);
  expect(state().sessions[1]?.id).toBe(forgeId + "/replacement");
  expect(state().archivedCount).toBeNull();
});

test("a suggestion and Undo use the id on the owning computer", async () => {
  const { source, b } = await live();
  const owner = source.forMachine(forgeId);
  const pending = owner.suggestName(key, "Before");
  expect(b.requests.at(-1)).toMatchObject({
    method: "sessions.suggestName",
    params: { session: raw, title: "Before" },
  });
  b.replyTo("sessions.suggestName", result({ title: "After" }));
  expect(await pending).toEqual(ok("After"));
  const undo = owner.rename(key, "Before", "After");
  expect(b.requests.at(-1)).toMatchObject({
    method: "sessions.rename",
    params: { session: raw, title: "Before", expected: "After" },
  });
  b.replyTo("sessions.rename", result({}));
  expect(await undo).toEqual(ok(undefined));
});

test("a links request goes to the session's own machine with its id there", async () => {
  const { source, b } = await live();
  const listed = source.links("links.list", { session: key });
  const { params } = b.requests.find((request) => request.method === "links.list")!;
  expect([forgeId + "/" + (params as { session: string }).session]).toEqual([key]);
  const empty = { pulls: [], issues: [], stacks: [] };
  b.replyTo("links.list", result(empty));
  expect(await listed).toEqual(ok(empty));
});

test("a rename keeps the source, a route edit immediately discards it and its outstanding replies", async () => {
  const { source, b, machines, server, fakes } = await live();
  const bound = source.forMachine(forgeId);
  const old = source.getState()!.sessions[1];
  const renamed = { ...remote, name: "Renamed" };
  machines.set([local, renamed]);
  expect(source.forMachine(forgeId)).toBe(bound);
  expect(source.getState()?.machines[1]?.name).toBe("Renamed");
  expect(source.getState()?.sessions[1]).toBe(old);
  const pending = bound.rename(key, "new");
  fakes[1] = fakeServer(connected(forgeId, 2));
  machines.set([local, { ...renamed, route: 2 }]);
  expect(source.getState()?.sessions).toHaveLength(1);
  expect(source.forMachine(forgeId)).not.toBe(bound);
  b.replyTo("sessions.rename", result({}));
  expect(await pending).toEqual(failed(appFailures.connection_lost));
  await tick();
  directory(fakes[1], "other", 2);
  await tick();
  expect(await bound.pin(key)).toEqual(failed(appFailures.not_connected));
  expect(fakes[1].waiting()).toEqual([]);
  machines.set([local, { ...renamed, route: 2, active: false }]);
  expect(source.getState()?.sessions).toHaveLength(1);
  expect(source.getState()?.machines[1]).toMatchObject({ active: false, archivedCount: null });
  expect(server).toHaveBeenCalledTimes(3);
});

test("eight reconnecting machines keep unanswered follows in their slots until settlement or expiry", async () => {
  const rows = summaries(8);
  const { source, fakes } = await live(rows);
  const pending = () =>
    fakes.flatMap((f) => f.requests.filter((r) => r.method === "timeline.subscribe"));
  expect(pending()).toHaveLength(0);
  const listener = { item: vi.fn(), reload: vi.fn() };
  const stops = rows.map((row) => source.subscribeTimeline(row.id + "/" + raw, listener));
  const second = source.subscribeTimeline("local/" + raw, { ...listener });
  expect(pending()).toHaveLength(4);
  expect(pending().map((r) => r.params)).toEqual(Array(4).fill({ session: raw }));
  fakes.forEach((f, i) => f.setState(sshState(rows[i]!.id, { state: "unavailable" })));
  for (const request of pending()) request.resolve(result({}));
  await tick();
  for (const fake of fakes) fake.requests.splice(0);
  fakes.forEach((f, i) => f.setState(connected(rows[i]!.id, 2)));
  expect(pending()).toHaveLength(4);
  stops[0]!();
  expect(fakes[4]!.waiting()).not.toContain("timeline.subscribe");
  stops[5]!();
  second();
  expect(pending()).toHaveLength(4);
  expect(fakes[4]!.waiting()).not.toContain("timeline.subscribe");
  const page = result({ epoch: "t", seq: 1, reset: true, items: [], older: false }, 2);
  fakes[0]!.replyTo("timeline.subscribe", page);
  await tick();
  expect(listener.reload).not.toHaveBeenCalled();
  expect(fakes[4]!.waiting()).toContain("timeline.subscribe");
  expect(pending()).toHaveLength(4);
  fakes[1]!.replyTo("timeline.subscribe", page);
  await tick();
  expect(fakes[5]!.waiting()).not.toContain("timeline.subscribe");
  expect(fakes[6]!.waiting()).toContain("timeline.subscribe");
  expect(fakes[7]!.waiting()).not.toContain("timeline.subscribe");
  expect(listener.reload).toHaveBeenCalledTimes(1);
  stops[2]!();
  expect(pending()).toHaveLength(4);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(fakes[7]!.waiting()).not.toContain("timeline.subscribe");
  await tick();
  expect(fakes[7]!.waiting()).toContain("timeline.subscribe");
});

async function page(fake: FakeServer, epoch: string, values: number[], next: number | null = null) {
  fake.replyTo(
    "sessions.archived",
    result({
      epoch,
      sessions: values.map((at) => archivedEntity("s/" + at, 1, at)),
      next: next === null ? null : { at: next, id: "s/" + next },
    }),
  );
  await tick();
}
test("drawer serializes machines, honors whole-id ties at the frontier, and advances through empty pages", async () => {
  const { a, b, source, machines } = await live();
  const ids = () => source.getState()!.archived.sessions.map((s) => s.id);
  expect(source.getState()?.archivedCount).toBe(3);
  source.loadArchived();
  source.loadArchived();
  await tick();
  expect(a.waiting()).toEqual(["sessions.archived"]);
  expect(b.waiting()).toEqual([]);
  await page(a, "e0", [12, 8], 8);
  expect(ids()).toEqual([]);
  await page(b, "e1", [10, 8, 6], 6);
  expect(ids()).toEqual(["local/s/12", forgeId + "/s/10", "local/s/8"]);
  source.loadArchived();
  await tick();
  expect(a.requests[0]?.params).toEqual({ before: { id: "s/8", at: 8 } });
  for (const i of [7, 6, 5, 4, 3, 2]) await page(a, "e0", [], i);
  expect(ids().slice(-2)).toEqual([forgeId + "/s/8", forgeId + "/s/6"]);
  source.loadArchived();
  await tick();
  expect(b.requests[0]?.params).toEqual({ before: { id: "s/6", at: 6 } });
  await page(b, "e1", [4, 1]);
  expect(ids().at(-1)).toBe(forgeId + "/s/4");
  source.loadArchived();
  await tick();
  expect(a.requests[0]?.params).toEqual({ before: { id: "s/2", at: 2 } });
  await page(a, "e0", []);
  expect(ids().at(-1)).toBe(forgeId + "/s/1");
  machines.set([local, { ...remote, selection: 1 }]);
  expect(source.getState()?.archivedCount).toBe(2);
  expect(ids().every((id) => id.startsWith(forgeId))).toBe(true);
  b.setState(sshState(forgeId, { state: "unavailable" }));
  await tick();
  expect(source.getState()?.archived.incomplete).toEqual(["Forge"]);
  expect(ids()).toHaveLength(5);
  b.setState(connected(forgeId, 2));
  directory(b, "reset", 2);
  await tick();
  expect(ids()).toEqual([]);
  expect(source.getState()?.archived.loaded).toBe(false);
});

test("failure is partial and retryable, and a full frontier stops paging", async () => {
  const { a, b, source } = await live();
  source.loadArchived();
  await tick();
  a.replyTo("sessions.archived", { outcome: "error", code: "error", message: "Oops" });
  await tick();
  await page(b, "e1", [3]);
  const list = () => source.getState()!.archived;
  expect(list().failure?.message).toContain("This computer: Oops");
  expect(list().sessions[0]?.id).toBe(forgeId + "/s/3");
  source.loadArchived(true);
  await tick();
  for (let at = 1000; at > 50; at -= 50) {
    await page(
      a,
      "e0",
      Array.from({ length: 50 }, (_, i) => at - i),
      at - 49,
    );
    source.loadArchived();
    await tick();
  }
  await page(a, "e0", [50], 50);
  expect(list()).toMatchObject({ failure: null, full: true });
  expect(list().sessions).toHaveLength(951);
  source.loadArchived();
  await tick();
  expect(a.waiting()).toEqual([]);
});

test("search waits for loads, limits by code point, returns the ten newest and ignores superseded replies", async () => {
  const { a, b, source, machines } = await live();
  source.loadArchived();
  const search = source.searchArchived("🐋".repeat(201));
  await tick();
  expect(a.waiting()).toEqual(["sessions.archived"]);
  await page(a, "e0", []);
  expect(a.waiting()).toHaveLength(0);
  await page(b, "e1", []);
  expect(a.requests[0]?.params).toEqual({ query: "🐋".repeat(200) });
  expect(b.waiting()).toHaveLength(0);
  await page(a, "e0", [12, 10, 8, 6, 4, 2]);
  await page(b, "e1", [11, 9, 7, 5, 3, 1]);
  const answer = await search;
  expect(answer?.ok && answer.value.map((s) => s.archivedAt)).toEqual([
    12, 11, 10, 9, 8, 7, 6, 5, 4, 3,
  ]);
  expect(answer?.ok && answer.value[0]).toBe(
    source.getState()!.sessions.find((s) => s.id === "local/s/12"),
  );
  const old = source.searchArchived("old");
  await tick();
  const next = source.searchArchived("next");
  await page(a, "e0", [20]);
  expect(await old).toBeNull();
  expect(a.requests[0]?.params).toEqual({ query: "next" });
  machines.set([local, { ...remote, selection: 1 }]);
  await page(a, "e0", []);
  expect(await next).toBeNull();
  expect(b.waiting()).toEqual([]);
});

test("a bound source stops only its own copy of the same session and item", async () => {
  const { source, a, b } = await live();
  const item = "local/run";
  const localSource = source.forMachine("local");
  const remoteSource = source.forMachine(forgeId);
  expect(await localSource.stopSubagent(key, item)).toEqual(failed(missingMachine));
  const remoteStop = remoteSource.stopSubagent(key, item);
  const method = "sessions.stopSubagent";
  expect(a.requests).toHaveLength(0);
  expect(b.requests).toMatchObject([{ method, params: { session: raw, item } }]);
  const localStop = localSource.stopSubagent("local/" + raw, item);
  expect(a.requests).toMatchObject([{ method, params: { session: raw, item } }]);
  a.replyTo(method, result({}));
  b.replyTo(method, { outcome: "error", code: "session_busy", message: "Busy" });
  expect(await localStop).toEqual(ok(undefined));
  expect(await remoteStop).toEqual(failed("Busy", "session_busy"));
});

test("each bound source offers the GitHub sign-in of its own server", async () => {
  const { source, b } = await live();
  b.setState(connectedState(2, "1", [forgeSignInFeature], forgeId));
  directory(b, "restart", 2);
  await tick();
  expect(source.forMachine("local").forgeSignIn()).toBeNull();
  const params = { forge: "github", git: true } as const;
  void source.forMachine(forgeId).forgeSignIn()?.start(params);
  expect(b.requests.at(-1)).toMatchObject({ method: "forge.signIn", params });
});

test("a press before the merged list publishes a reconnect cannot reach the new connection", async () => {
  const { source, b } = await live();
  const paint = vi.fn();
  vi.stubGlobal("requestAnimationFrame", paint.mockReturnValue(1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const target = source.forMachine(forgeId);
  b.setState(connected(forgeId, 2));
  directory(b, "restart", 2);
  await tick();
  const stale = target.stopSubagent(key, "run");
  expect(b.waiting()).not.toContain("sessions.stopSubagent");
  expect(await stale).toEqual(failed(appFailures.connection_lost));
  paint.mock.calls[0]![0]();
  const fresh = target.stopSubagent(key, "run");
  b.replyTo("sessions.stopSubagent", result({}, 2));
  expect(await fresh).toEqual(ok(undefined));
});

test("translate timeline references but keep the server's item ids and unknown items", async () => {
  const { source, b, a } = await live();
  const listener = { item: vi.fn(), reload: vi.fn() };
  const leave = source.subscribeTimeline(key, listener);
  const reading = source.fetchTimeline(key, 4);
  const user = {
    id: "i",
    kind: "user",
    text: "hi",
    seq: 1,
    rev: 1,
    time: 1,
    from: { session: "source/1" },
  };
  const items = [
    user,
    timelineItemSchema.parse({ id: "j", kind: "subagent", seq: 2, rev: 2, time: 2 }),
  ];
  expect(b.requests.find((r) => r.method === "timeline.fetch")?.params).toEqual({
    session: raw,
    before: 4,
  });
  b.replyTo("timeline.fetch", result({ items, older: true }));
  b.replyTo("timeline.subscribe", result({ epoch: "e", seq: 2, reset: true, items, older: true }));
  const page = await reading;
  expect(page.items).toMatchObject([
    { id: "i", from: { session: forgeId + "/source/1" } },
    { id: "j", kind: "unknown" },
  ]);
  await tick();
  expect(listener.reload).toHaveBeenCalledWith(page);
  const held = vi.fn();
  const caughtUp = vi.fn();
  const leaveAgain = source.subscribeTimeline(key, { ...listener, held, caughtUp });
  expect(held).toHaveBeenCalledWith(page);
  expect(caughtUp).toHaveBeenCalledOnce();
  leaveAgain();
  leave();
  expect(b.requests[0]?.params).toEqual({ session: raw });
  expect(a.requests).toEqual([]);
});

test.each([true, false])(
  "quotes use the other computer's features (supported: %s)",
  async (supported) => {
    const { source, b } = await live();
    b.setState(connectedState(2, "1", supported ? ["quote-places"] : [], forgeId));
    directory(b, "e1", 2);
    await tick();
    const quotes = [{ item: "answer", seq: 1, start: 0, end: 3 }];
    const text = "> A\n\nWhy?";
    const sent = source.send(
      forgeId + "/" + raw,
      text,
      "start",
      [],
      undefined,
      undefined,
      undefined,
      quotes,
    );
    expect(b.requests.find((r) => r.method === "sessions.send")?.params).toEqual({
      session: raw,
      text,
      ...(supported && { quotes }),
    });
    b.replyTo("sessions.send", result({}, 2));
    expect((await sent).ok).toBe(true);
  },
);

test("a missing awaited start is reported even when it never reached the merged array", async () => {
  const { source, b } = await live();
  const start = source.startSession({
    project: forgeId + "/p1",
    agent: "fake",
    mode: null,
    model: null,
    thinkingLevel: null,
    text: "go",
  });
  b.replyTo("sessions.start", result({ session: sessionEntity("lost", 2) }));
  await tick();
  b.replyTo("sessions.send", result({}));
  expect(await start).toEqual({ outcome: "started", session: forgeId + "/lost" });
  const changes = vi.fn();
  source.subscribe(changes);
  b.setState(connected(forgeId, 2));
  directory(b, "restart", 2);
  await tick();
  expect(b.requests.find((r) => r.method === "sessions.get")?.params).toEqual({
    sessions: ["lost"],
  });
  b.replyTo("sessions.get", result({ epoch: "restart", sessions: [], missing: ["lost"] }, 2));
  await tick();
  expect(changes.mock.calls.at(-1)?.[0].removedSessions).toEqual([forgeId + "/lost"]);
});

test("the same run id and settings on different machines stay with their bound sources", async () => {
  const { source, a, b, machines } = await live();
  const here = source.forMachine("local"),
    there = source.forMachine(forgeId);
  const one = vi.fn(),
    two = vi.fn();
  const off = here.subscribeSetup(one);
  const leave = there.subscribeSetup(two);
  const params = { agent: "fake", action: "install" } as const;
  const start = source.setupStart(forgeId, params);
  const run = {
    ...params,
    id: crypto.randomUUID(),
    started: 0,
    state: "running",
    ended: null,
    exitCode: null,
    check: null,
  };
  b.replyTo("agents.setupStart", result({ run }));
  expect(await start).toEqual(ok(run));
  for (const [fake, text] of [
    [a, "here"],
    [b, "there"],
  ] as const) {
    fake.emit({
      kind: "event",
      connection: 1,
      name: "agents.setupOutput",
      data: { run: run.id, text },
    });
  }
  expect(one.mock.calls.map(([event]) => event.data.text)).toEqual(["here"]);
  expect(two.mock.calls.map(([event]) => event.data.text)).toEqual(["there"]);
  const runs = there.setupRuns();
  b.replyTo("agents.setupRuns", result({ runs: [run] }));
  expect(await runs).toEqual(ok([run]));
  machines.set([local, { ...remote, selection: 1 }]);
  expect(source.forMachine(forgeId)).toBe(there);
  a.changed(1, "e0", 1, 2, [
    {
      kind: "settings",
      id: "machine",
      seq: 2,
      data: {
        defaultPermissionMode: "default",
        defaultProjectTrust: "ask",
        branchPrefix: "local/",
      },
    },
  ]);
  b.changed(1, "e1", 1, 2, [
    {
      kind: "settings",
      id: "machine",
      seq: 2,
      data: {
        defaultPermissionMode: "default",
        defaultProjectTrust: "ask",
        branchPrefix: "remote/",
      },
    },
  ]);
  await tick();
  expect(there.getState()?.settings?.branchPrefix).toBe("remote/");
  expect(here.getState()?.settings?.branchPrefix).toBe("local/");
  expect(source.getState()?.settings).toBe(there.getState()?.settings);
  const write = there.updateSettings({ branchPrefix: "changed/" });
  b.changed(1, "e1", 2, 3, [
    {
      kind: "settings",
      id: "machine",
      seq: 3,
      data: {
        defaultPermissionMode: "default",
        defaultProjectTrust: "ask",
        branchPrefix: "changed/",
      },
    },
  ]);
  b.replyTo("settings.update", result({}));
  expect(await write).toEqual(ok(undefined));
  expect(there.getState()?.settings?.branchPrefix).toBe("changed/");
  expect(a.waiting()).toEqual([]);
  off();
  leave();
});

test("the visible frame fallback fires at 100 ms and teardown cancels both callbacks and the follow", async () => {
  const { source, parts } = await mock();
  const paint = vi.fn().mockReturnValue(5),
    cancel = vi.fn();
  vi.stubGlobal("requestAnimationFrame", paint);
  vi.stubGlobal("cancelAnimationFrame", cancel);
  const part = parts[1]!;
  const stop = vi.fn();
  const sub = vi.spyOn(part, "subscribeTimeline").mockReturnValue(stop);
  const listener = { item: vi.fn(), reload: vi.fn() };
  const leave = source.subscribeTimeline(key, listener);
  const changed = vi.fn();
  source.subscribe(changed);
  part.put({ sessions: [session(raw, { title: "one" })] });
  await vi.advanceTimersByTimeAsync(99);
  expect(changed).not.toHaveBeenCalled();
  await tick();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(cancel).toHaveBeenCalledWith(5);
  const timers = vi.getTimerCount();
  part.put({ sessions: [session(raw, { title: "two" })] });
  expect(vi.getTimerCount()).toBe(timers + 1);
  source.close();
  expect(vi.getTimerCount()).toBe(timers);
  expect(cancel).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledTimes(1);
  sub.mock.calls[0]![1].reload({ items: [], hasOlder: false });
  expect(listener.reload).not.toHaveBeenCalled();
  leave();
  expect(stop).toHaveBeenCalledTimes(1);
});

test("answering sessions keep their machine on fetch, reload and pushed items", async () => {
  const { source, b } = await live();
  const listener = { item: vi.fn(), reload: vi.fn() };
  source.subscribeTimeline(key, listener);
  const reading = source.fetchTimeline(key, 2);
  const question = {
    id: "q",
    kind: "request" as const,
    request: "r",
    seq: 1,
    rev: 1,
    time: 1,
    details: { kind: "question" as const, questions: [] },
    outcome: "answered" as const,
    answeredBy: { session: "answer/s" },
  };
  const items = [question];
  b.replyTo("timeline.fetch", result({ items, older: false }));
  b.replyTo("timeline.subscribe", result({ epoch: "e", seq: 1, reset: true, items, older: false }));
  const fetched = await reading;
  await tick();
  b.emit({
    kind: "event",
    name: "timeline.changed",
    connection: 1,
    data: {
      session: raw,
      epoch: "e",
      previous: 1,
      seq: 2,
      items: [{ ...question, id: "q2", seq: 2, rev: 2 }],
    },
  });
  await tick();
  const expected = { answeredBy: { session: forgeId + "/answer/s" } };
  expect(fetched.items[0]).toMatchObject(expected);
  expect(listener.reload.mock.calls[0]![0].items[0]).toMatchObject(expected);
  expect(listener.item.mock.calls[0]![0]).toMatchObject(expected);
});

test("a failing archive can retry independently while healthy pages advance", async () => {
  const { a, b, source } = await live();
  const fail = async () => {
    a.replyTo("sessions.archived", { outcome: "error", code: "error", message: "Oops" });
    await tick();
  };
  source.loadArchived();
  await tick();
  await fail();
  await page(b, "e1", [8], 8);
  source.loadArchived();
  await tick();
  expect(b.requests[0]?.params).toEqual({ before: { id: "s/8", at: 8 } });
  await page(b, "e1", [7], 7);
  source.loadArchived(true);
  await tick();
  await fail();
  source.loadArchived();
  await tick();
  await page(b, "e1", [6]);
  expect(source.getState()?.archived).toMatchObject({
    more: false,
    incomplete: ["This computer"],
    failure: { message: "This computer: Oops" },
  });
  expect(source.getState()?.archived.sessions.map((s) => s.archivedAt)).toEqual([8, 7, 6]);
});

test("an offline frontier stops hiding healthy rows and taking their next page", async () => {
  const { a, b, source } = await live();
  source.loadArchived();
  await tick();
  await page(a, "e0", [12], 12);
  await page(b, "e1", [8], 8);
  expect(source.getState()?.archived.sessions).toHaveLength(1);
  a.setState(sshState("local", { state: "unavailable" }));
  await tick();
  expect(source.getState()?.archived.sessions).toHaveLength(2);
  source.loadArchived();
  await tick();
  expect(b.requests[0]?.params).toEqual({ before: { id: "s/8", at: 8 } });
});

test("without a local server and a chosen connection, the first connection counts", async () => {
  const { source, parts, machines, rows } = await mock();
  machines.set([rows[1]!]);
  await tick();
  expect(source.getState()?.filter).toBeNull();
  expect(source.getConnection()).toEqual(parts[1]!.getConnection());
});

test.each([
  [forgeId, ["local", forgeId], forgeId],
  [null, [forgeId, "local"], "local"],
  [null, [forgeId, anvilId], forgeId],
  [null, [], "local"],
])("chosen %s among %j, the connection that counts is %s", (chosen, ids, expected) => {
  expect(
    defaultMachine(
      chosen,
      ids.map((id) => ({ id })),
    ),
  ).toBe(expected);
});

test("a local archive search survives removal of an excluded machine", async () => {
  const { a, source, machines } = await live();
  const selected = { ...local, selection: 1 };
  machines.set([selected, remote]);
  const pending = source.searchArchived("needle");
  await tick();
  machines.set([selected]);
  await page(a, "e0", [7]);
  expect(await pending).toMatchObject({ ok: true, value: [{ id: "local/s/7" }] });
});

test("the merged search sends 200 code points and discards late answers even if the part ignores cancellation", async () => {
  const { source, parts, rows, machines } = await mock();
  const held = deferred<Outcome<readonly Session[]>>();
  const search = vi.spyOn(parts[0]!, "searchArchived").mockReturnValueOnce(held.promise);
  const pending = source.searchArchived("🐋".repeat(201));
  await tick();
  expect(search).toHaveBeenCalledWith("🐋".repeat(200));
  machines.set([rows[0]!, { ...rows[1]!, selection: 1 }]);
  held.resolve(ok([session(raw)]));
  expect(await pending).toBeNull();
});

test("a filter change drops the rest of an earlier archive load", async () => {
  const { source, machines, a, b } = await live();
  source.loadArchived();
  await tick();
  machines.set([{ ...local, selection: 1 }, remote]);
  await page(a, "e0", [9]);
  expect(b.waiting()).toEqual([]);
  expect(source.getState()?.archived.loading).toBe(false);
});

test("a late archive completion cannot clear a new filter's loading state", async () => {
  const { source, machines, a, b } = await live();
  source.loadArchived();
  await tick();
  machines.set([local, { ...remote, selection: 1 }]);
  source.loadArchived();
  await page(a, "e0", [10]);
  expect(source.getState()?.archived.loading).toBe(true);
  await page(b, "e1", [5]);
  expect(source.getState()?.archived.loading).toBe(false);
});

test("retiring a machine releases its pending archive page without an answer", async () => {
  const { source, machines, parts, rows } = await mock();
  const first = parts[0]!;
  const state = first.getState()!;
  vi.spyOn(first, "loadArchived").mockImplementation(() => {
    vi.spyOn(first, "getState").mockReturnValue({
      ...state,
      archived: { ...state.archived, loading: true },
    });
  });
  source.loadArchived();
  await tick();
  expect(source.getState()?.archived.loading).toBe(true);
  machines.set([rows[1]!]);
  const search = vi.spyOn(parts[1]!, "searchArchived");
  void source.searchArchived("remaining");
  await tick();
  expect(search).toHaveBeenCalledWith("remaining");
});

test("cancelling four unanswered subscriptions keeps the other four queued and closing clears expiry timers", async () => {
  const rows = summaries(8);
  const { source, fakes } = await live(rows);
  const before = vi.getTimerCount();
  const stops = rows.map((row) =>
    source.subscribeTimeline(row.id + "/" + raw, { item: vi.fn(), reload: vi.fn() }),
  );
  for (const stop of stops.slice(0, 4)) stop();
  await tick();
  expect(
    fakes.flatMap((f) => f.waiting().filter((method) => method === "timeline.subscribe")),
  ).toHaveLength(4);
  source.close();
  expect(vi.getTimerCount()).toBe(before);
});

test("launchers and queued senders keep opaque suffixes and are qualified only on their machine", async () => {
  const { source, a, b } = await live();
  const sender = "x/" + "🐋".repeat(198);
  const whole = forgeId + "/" + sender;
  a.changed(1, "e0", 1, 2, [sessionEntity(raw, 2, { startedBy: null })]);
  b.changed(1, "e1", 1, 2, [sessionEntity(raw, 2, { startedBy: sender })]);
  await tick();
  const sessions = source.getState()!.sessions;
  expect(sessions.find((s) => s.id === key)?.startedBy).toBe(whole);
  expect(sessions.find((s) => s.id === "local/" + raw)?.startedBy).toBeNull();
  const read = source.forMachine(forgeId).queue(key);
  expect(b.requests[0]?.params).toEqual({ session: raw });
  const entry = { id: "entry/1", kind: "steer", text: "work", at: 1 };
  b.replyTo(
    "sessions.queue",
    result({
      entries: [
        { ...entry, from: { session: sender } },
        { ...entry, id: "person" },
      ],
    }),
  );
  expect(await read).toStrictEqual(
    ok([
      { ...entry, from: { session: whole } },
      { ...entry, id: "person" },
    ]),
  );
  expect(a.waiting()).toEqual([]);
});

test("displayed references reject foreign ids and stop once when their source retires", async () => {
  const { source, parts, machines, rows } = await mock();
  const stop = vi.fn();
  const show = vi.spyOn(parts[1]!, "showReference").mockReturnValue(stop);
  const localShow = vi.spyOn(parts[0]!, "showReference");
  const remote = source.forMachine(forgeId);
  source.showReference(raw)();
  source.showReference(anvilId + "/" + raw)();
  source.forMachine("local").showReference(key)();
  expect(localShow).not.toHaveBeenCalled();
  expect(show).not.toHaveBeenCalled();
  const leave = remote.showReference(key);
  expect(show).toHaveBeenCalledExactlyOnceWith(raw);
  machines.set([rows[0]!]);
  expect(stop).toHaveBeenCalledOnce();
  leave();
  remote.showReference(key)();
  expect(stop).toHaveBeenCalledOnce();
  expect(show).toHaveBeenCalledOnce();
});

test("a scoped switch uses the selected session's machine for its parent, agent list and action", async () => {
  const { source, parts } = await mock();
  const remote = parts[1]!;
  remote.put({
    sessions: [
      session(raw, { parent: "parent", mode: "auto" }),
      session("parent", { mode: "ask" }),
    ],
  });
  await tick();
  const localList = vi.spyOn(parts[0]!, "listAgents");
  const remoteList = vi.spyOn(remote, "listAgents");
  const scope = source.forMachine(forgeId);
  expect(await scope.listAgents()).toMatchObject({
    ok: true,
    value: expect.arrayContaining([
      expect.objectContaining({ id: "sample-ready", tools: true }),
      expect.objectContaining({ id: "sample-careful", tools: false }),
    ]),
  });
  expect(remoteList).toHaveBeenCalledOnce();
  expect(localList).not.toHaveBeenCalled();
  expect(await scope.switchAgent(key, "sample-careful")).toEqual(ok(undefined));
  await tick();
  const rows = scope.getState()!.sessions;
  expect(rows.find((s) => s.id === key)).toMatchObject({
    parent: forgeId + "/parent",
    mode: "ask",
    agent: "sample-careful",
  });
  expect(rows.find((s) => s.id === "local/" + raw)?.agent).toBe("sample-ready");
  expect((await scope.fetchTimeline(key)).items[0]).toMatchObject({
    kind: "agent-switch",
    to: { id: "sample-careful" },
  });
  const remoteSwitch = vi.spyOn(remote, "switchAgent");
  expect(await scope.switchAgent(key, "sample-careful", false)).toEqual(ok(undefined));
  expect(remoteSwitch).toHaveBeenCalledWith(raw, "sample-careful", false);
  expect((await scope.fetchTimeline(key)).items.at(-1)).toMatchObject({
    kind: "agent-switch",
    handover: "Started the agent anew without a summary.",
  });
  expect(await source.forMachine("local").switchAgent(key, "sample-ready")).toEqual(
    failed(missingMachine),
  );
});

test("matching child ids route Stop, archive and limits only to the captured machine, even when filtered or replaced", async () => {
  const { source, parts, machines, rows } = await mock();
  for (const part of parts)
    part.put({
      sessions: [session(raw, { parent: "parent", state: "working" }), session("parent")],
    });
  machines.set([{ ...rows[0]!, selection: 1 }, rows[1]!]);
  await tick();
  const target = source.forMachine(forgeId);
  const parent = forgeId + "/parent";
  const localStop = vi.spyOn(parts[0]!, "stop");
  const remoteStop = vi.spyOn(parts[1]!, "stop");
  const remoteArchive = vi.spyOn(parts[1]!, "archive");
  const update = vi.spyOn(parts[1]!, "updateSettings");
  expect(target.getState()?.sessions.find((s) => s.id === key)?.parent).toBe(parent);
  expect(target.getState()?.sessions.find((s) => s.id === "local/" + raw)?.parent).toBe(
    "local/parent",
  );
  await target.stop(parent);
  expect(remoteStop).toHaveBeenCalledExactlyOnceWith("parent");
  expect(localStop).not.toHaveBeenCalled();
  await target.archive(key);
  expect(remoteArchive).toHaveBeenCalledExactlyOnceWith(raw);
  await target.updateSettings({ subagentDepth: 7 });
  expect(update).toHaveBeenCalledExactlyOnceWith({ subagentDepth: 7 });
  expect(parts[0]!.getState()?.settings?.subagentDepth).toBe(4);
  machines.set([rows[0]!]);
  machines.set(rows);
  await tick();
  expect((await target.stop(key)).ok).toBe(false);
  expect((await target.archive(key)).ok).toBe(false);
  expect((await target.updateSettings({ subagentDepth: 3 })).ok).toBe(false);
  expect(remoteStop).toHaveBeenCalledOnce();
  expect(remoteArchive).toHaveBeenCalledOnce();
  expect(update).toHaveBeenCalledOnce();
});

test("move binds the whole id to one machine across a filter change and rejects a retired route", async () => {
  const { source, parts, machines } = await mock();
  const id = "/" + "🐋".repeat(199);
  const whole = forgeId + "/" + id;
  const home = parts[0]!,
    away = parts[1]!;
  for (const part of parts) part.put({ sessions: [session(id, { parent: raw, startedBy: raw })] });
  await tick();
  const localMove = vi.spyOn(home, "moveToWorktree");
  const move = vi.spyOn(away, "moveToWorktree");
  const scoped = source.forMachine(forgeId);
  expect(await scoped.moveToWorktree("local/" + id)).toMatchObject({ ok: false });
  expect(await scoped.moveToWorktree(whole + "x")).toMatchObject({ ok: false });
  const pending = scoped.moveToWorktree(whole, "topic");
  machines.set([{ ...local, selection: 1 }, remote]);
  expect(await pending).toMatchObject({
    ok: true,
    value: {
      session: {
        id: whole,
        project: forgeId + "/p1",
        machine: forgeId,
        parent: key,
        startedBy: key,
      },
    },
  });
  expect(move).toHaveBeenCalledExactlyOnceWith(id, "topic");
  expect(localMove).not.toHaveBeenCalled();
  const late = scoped.moveToWorktree(key);
  machines.set([local]);
  expect(await late).toMatchObject({ ok: false, failure: { code: "connection_lost" } });
  expect(await scoped.moveToWorktree(key)).toMatchObject({
    ok: false,
    failure: { code: "not_connected" },
  });
  expect(move).toHaveBeenCalledTimes(2);
});

test("a worktree or reconnect already received before the next merged frame prevents dispatch", async () => {
  const { source, parts } = await mock();
  const remoteSource = parts[1]!;
  const move = vi.spyOn(remoteSource, "moveToWorktree");
  remoteSource.put({
    sessions: [session(raw, { worktree: { branch: "elsewhere", state: "ready" } })],
  });
  expect((await source.moveToWorktree(key)).ok).toBe(false);
  remoteSource.put({ sessions: [session(raw)] });
  vi.spyOn(remoteSource, "getConnection").mockReturnValue({ source: "sample" });
  expect((await source.moveToWorktree(key)).ok).toBe(false);
  expect(move).not.toHaveBeenCalled();
});

test("MCP ids are local to the chosen source and only its own project ids cross the boundary", async () => {
  const { source, parts } = await mock();
  const view = source.forMachine(forgeId);
  const target = { connection: view.getConnection(), directory: view.getState()!.mcp! };
  expect(source.root.changeMcp).toBeUndefined();
  expect(target.directory.switches[0]?.id).toBe(forgeId + "/p1");
  const send = vi.spyOn(parts[1]!, "changeMcp");
  const change = (id: string) =>
    view.changeMcp!(target, {
      method: "mcp.setSwitch",
      params: { server: "docs", scope: "project", id, on: false },
    });
  expect((await change("local/p1")).ok).toBe(false);
  expect(send).not.toHaveBeenCalled();
  expect((await change(forgeId + "/p1")).ok).toBe(true);
  expect(send.mock.calls[0]?.[1]).toEqual({
    method: "mcp.setSwitch",
    params: { server: "docs", scope: "project", id: "p1", on: false },
  });
  expect((await change(forgeId + "/p1")).ok).toBe(false);
  await tick();
  expect(view.getState()?.mcp?.switches[0]?.on).toBe(false);
  expect(source.forMachine("local").getState()?.mcp?.switches[0]?.on).toBe(true);
});

test("MCP writes check the live part before a batched flush and drop replies after replacement", async () => {
  const { source, a, b, machines } = await live();
  const entity = {
    kind: "mcp",
    id: "machine",
    seq: 2,
    data: { servers: [], switches: [] },
  } as const;
  for (const [index, fake] of [a, b].entries())
    fake.changed(1, "e" + index, 1, 2, [{ ...entity, data: { servers: [], switches: [] } }]);
  await tick();
  const view = source.forMachine(forgeId);
  const target = () => ({ connection: view.getConnection(), directory: view.getState()!.mcp! });
  const first = target();
  const add = {
    method: "mcp.add" as const,
    params: {
      name: "docs",
      enabled: false,
      transport: { kind: "command" as const, command: "sample", args: [], env: {}, secretEnv: [] },
    },
  };
  b.changed(1, "e1", 2, 3, [{ ...entity, seq: 3, data: { servers: [], switches: [] } }]);
  expect((await view.changeMcp!(first, add)).ok).toBe(false);
  expect(b.waiting()).not.toContain("mcp.add");
  await tick();
  machines.set([{ ...local, selection: 1 }, remote]);
  const current = target();
  const sent = view.changeMcp!(current, add);
  expect(b.requests.at(-1)).toMatchObject({ ...add, options: { connection: 1 } });
  expect(a.waiting()).not.toContain("mcp.add");
  machines.set([local, { ...remote, route: 2 }]);
  b.replyTo("mcp.add", result({}));
  expect((await sent).ok).toBe(false);
  expect((await view.changeMcp!(current, add)).ok).toBe(false);
  expect(b.waiting()).not.toContain("mcp.add");
});

test("MCP dispatch checks the live connection even when the directory has not changed", async () => {
  const { source, parts } = await mock();
  const view = source.forMachine(forgeId);
  const target = { connection: view.getConnection(), directory: view.getState()!.mcp! };
  const part = parts[1]!;
  const write = vi.spyOn(part, "changeMcp");
  const replacement = { source: "sample" as const };
  vi.spyOn(part, "getConnection").mockReturnValue(replacement);
  expect((await view.changeMcp!(target, { method: "mcp.remove", params: { id: "docs" } })).ok).toBe(
    false,
  );
  expect(write).not.toHaveBeenCalled();
});

test("MCP discovery uses the selected live link and local project id, even with identical projects", async () => {
  const { source, a, b, machines } = await live();
  for (const [i, fake] of [a, b].entries())
    fake.changed(1, "e" + i, 1, 2, [
      { kind: "mcp", id: "machine", seq: 2, data: { servers: [], switches: [] } },
      { kind: "project", id: "p", seq: 2, data: { name: "Notes", path: "/sample" } },
    ]);
  await tick();
  const view = source.forMachine(forgeId);
  const target = { connection: view.getConnection(), directory: view.getState()!.mcp! };
  for (const whole of ["local/p", forgeId + "/missing", "p"])
    expect((await view.repoMcp!(target, whole)).ok).toBe(false);
  expect(b.waiting()).toEqual([]);
  const repo = view.repoMcp!(target, forgeId + "/p");
  expect(b.requests.at(-1)).toMatchObject({
    method: "mcp.repoFiles",
    params: { project: "p" },
    options: { connection: 1 },
  });
  b.replyTo("mcp.repoFiles", result({ files: [] }));
  expect(await repo).toEqual(ok({ files: [] }));
  const scan = view.scanMcp!(target);
  expect(b.requests.at(-1)).toMatchObject({
    method: "mcp.scanImports",
    params: {},
    options: { connection: 1 },
  });
  b.replyTo("mcp.scanImports", result({ found: [] }));
  expect(await scan).toEqual(ok({ found: [] }));
  const found = Array.from({ length: 200 }, (_, i) => String(i).padStart(64, "a"));
  for (const invalid of [[], ["a", "a"], ["a".repeat(65)], ["/"], [...found, "extra"]])
    expect((await view.importMcp!(target, invalid)).ok).toBe(false);
  expect(b.waiting()).toEqual([]);
  const imported = view.importMcp!(target, found);
  expect(b.requests.at(-1)).toMatchObject({
    method: "mcp.importServers",
    params: { found },
    options: { connection: 1 },
  });
  expect(JSON.stringify(b.requests.at(-1)).length).toBeLessThan(16 * 1024);
  b.replyTo("mcp.importServers", { outcome: "failure", reason: "timeout" });
  expect(await imported).toMatchObject({ ok: false, failure: { code: "uncertain" } });
  const save = view.updateSettings({ agentAnswerScope: "any" });
  expect(b.requests.at(-1)).toMatchObject({
    method: "settings.update",
    params: { agentAnswerScope: "any" },
  });
  b.replyTo("settings.update", result({}));
  expect((await save).ok).toBe(true);
  const pending = view.scanMcp!(target);
  machines.set([local, { ...remote, route: 2 }]);
  b.replyTo("mcp.scanImports", result({ found: [] }));
  expect((await pending).ok).toBe(false);
  expect((await view.importMcp!(target, ["a"])).ok).toBe(false);
  expect(a.waiting()).toEqual([]);
});

test("computer use belongs to the requested computer even with the same session id elsewhere", async () => {
  const { source, parts } = await mock();
  const localRead = vi.spyOn(parts[0]!, "computerUse");
  parts[1]!.computerUse = async () =>
    ok({ sessions: [{ session: raw, bytes: 50 }], other: {}, lowMemory: false, lowDisk: false });
  expect(await source.forMachine(forgeId).computerUse()).toMatchObject({
    ok: true,
    value: { sessions: [{ session: key, bytes: 50 }] },
  });
  expect(localRead).not.toHaveBeenCalled();
  const row = {
    id: "7-10",
    pid: 7,
    kind: "child" as const,
    name: "test",
    session: raw,
    stopToken: "ticket",
  };
  for (const part of parts)
    part.computerProcesses = async () => ok({ sampledAt: 10, processes: [row] });
  const localStop = vi.spyOn(parts[0]!, "stopProcess");
  const stop = vi.spyOn(parts[1]!, "stopProcess").mockResolvedValue(ok(undefined));
  const remote = source.forMachine(forgeId);
  expect(await remote.computerProcesses()).toEqual(
    ok({ sampledAt: 10, processes: [{ ...row, session: key }] }),
  );
  const request = { session: key, stopToken: "ticket", action: "interrupt" as const };
  expect((await remote.stopProcess({ ...request, session: "local/" + raw })).ok).toBe(false);
  expect(await remote.stopProcess(request)).toEqual(ok(undefined));
  expect(stop).toHaveBeenCalledExactlyOnceWith({ ...request, session: raw });
  expect(localStop).not.toHaveBeenCalled();
});

test("an older computer's branch cannot displace newer titles from another computer", async () => {
  const { source, a, b } = await live();
  const search = source.searchArchived("cache");
  await tick();
  await page(a, "e0", [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  b.replyTo(
    "sessions.archived",
    result({
      epoch: "e1",
      sessions: [
        archivedEntity("old", 1, 1, {
          title: "cache",
          worktree: { branch: "cache", state: "ready" },
        }),
      ],
      next: null,
    }),
  );
  await tick();
  const answer = await search;
  expect(answer?.ok && answer.value.map((row) => row.archivedAt)).toEqual([
    11, 10, 9, 8, 7, 6, 5, 4, 3, 2,
  ]);
});

test("media reads stay on the owning computer for both session files and uploads", async () => {
  const { source, parts } = await mock();
  const here = vi.spyOn(parts[0]!, "openMedia");
  const there = vi.spyOn(parts[1]!, "openMedia");
  const remote = source.forMachine(forgeId);
  await remote.openMedia({ session: key, path: "sound.wav" }, "sound.wav", "v1");
  await remote.openMedia({ attachment: "a1" }, "take.webm");
  expect(there.mock.calls).toEqual([
    [{ session: raw, path: "sound.wav" }, "sound.wav", "v1"],
    [{ attachment: "a1" }, "take.webm"],
  ]);
  expect(here).not.toHaveBeenCalled();
});

test("command line choices and the resumed session stay on the chosen computer", async () => {
  const { source, parts } = await mock();
  const remote = source.forMachine(forgeId);
  const list = vi.spyOn(parts[1]!, "listCli");
  const resume = vi.spyOn(parts[1]!, "continueCli").mockResolvedValue(ok(raw));
  await remote.listCli();
  expect(list).toHaveBeenCalledOnce();
  expect(await remote.continueCli("choice", true)).toEqual(ok(key));
  expect(resume).toHaveBeenCalledWith("choice", true);
});

test("routes every comparison member through the selected computer and qualifies created sessions", async () => {
  const { source, parts } = await mock();
  const wrong = vi.spyOn(parts[0]!, "startComparison");
  const error = { code: "failed", message: "Missing model" };
  const right = vi.spyOn(parts[1]!, "startComparison").mockResolvedValue(
    ok({
      results: [
        { state: "started", session: "one" },
        { state: "not-started", error },
        { state: "not-sent", session: raw, error },
      ],
    }),
  );
  const request = {
    key: "63394994-92e2-43cc-b6ae-f23592533580",
    project: forgeId + "/p1",
    base: { kind: "current" as const },
    text: "Task",
    choices: ["a", "b", "c"].map((model) => ({ model, agent: "fake" })),
  };
  expect(await source.forMachine(forgeId).startComparison(request)).toEqual(
    ok({
      results: [
        { state: "started", session: forgeId + "/one" },
        { state: "not-started", error },
        { state: "not-sent", session: key, error },
      ],
    }),
  );
  expect(right).toHaveBeenCalledExactlyOnceWith({ ...request, project: "p1" });
  expect(wrong).not.toHaveBeenCalled();
});
