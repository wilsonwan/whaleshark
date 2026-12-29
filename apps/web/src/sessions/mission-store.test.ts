import { expect, test, vi } from "vite-plus/test";
import {
  missionKeptFilesFeature,
  missionLibraryFeature,
  missionLooksFeature,
  missionMethods,
  missionMovesFeature,
  missionNamesFeature,
  missionSchema,
  missionsFeature,
  missionSuggestionsFeature,
  missionUsageFeature,
  supportedFeatures,
  type Entity,
} from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop";
import { flush, connectedState } from "../test/server";
import { friends, missionId, ruleChangeId } from "../test/missions";
import { createMissions, tooOld, type MissionDetail, type MissionMethod } from "./mission-store";
import { mockMissions, type SampleSessions } from "./mock-missions";

type SampleSession = NonNullable<ReturnType<SampleSessions["find"]>>;

const live = (connection: number, features: string[] = [missionsFeature]) =>
  ({
    source: "server",
    live: true,
    machine: null,
    tooOld: false,
    state: connectedState(connection, "0.0.0", features),
  }) as const;

const row = (seq: number, updatedAt: number, removed = false) =>
  ({
    kind: "mission",
    id: missionId,
    seq,
    data: removed
      ? { removed: true }
      : {
          title: "First release",
          icon: "",
          state: "working",
          session: "chat",
          done: 0,
          total: 1,
          needsYou: 0,
          newDecisions: 0,
          createdAt: 1,
          updatedAt,
          archivedAt: null,
        },
  }) as Entity;

function setup() {
  const { mission } = friends(1000);
  const detail = (updatedAt: number): MissionDetail => ({
    mission: { ...mission.mission, updatedAt },
    parts: [],
    decisions: [],
    asks: [],
    files: [],
  });
  const replies: ((outcome: RequestOutcome<MissionMethod>) => void)[] = [];
  const request = vi.fn(
    () => new Promise<never>((resolve) => replies.push(resolve as (value: unknown) => void)),
  );
  const store = createMissions(request);
  const reply = async (updatedAt: number, connection = 1) => {
    replies.shift()!({ outcome: "result", connection, result: detail(updatedAt) } as never);
    await flush();
  };
  return { store, request, replies, reply };
}

test("a project that is shown is read, and read again after each change", async () => {
  const { store, request, reply } = setup();
  store.sync(live(1));
  store.apply([row(1, 10)]);
  expect(request).not.toHaveBeenCalled();
  const leave = store.follow(missionId);
  await reply(10);
  expect(store.known(missionId)?.mission.updatedAt).toBe(10);
  store.apply([row(2, 20)]);
  expect(request).toHaveBeenCalledTimes(2);
  store.apply([row(3, 30)]);
  await reply(20);
  expect(request).toHaveBeenCalledTimes(3);
  await reply(30);
  leave();
  store.apply([row(4, 40)]);
  expect(request).toHaveBeenCalledTimes(3);
});

test("an answer from an earlier connection is not taken", async () => {
  const { store, request, reply } = setup();
  store.sync(live(1));
  store.apply([row(1, 10)]);
  store.follow(missionId);
  store.sync(live(2));
  await reply(10, 1);
  expect(store.known(missionId)).toBeUndefined();
  expect(request).toHaveBeenCalledTimes(2);
  await reply(10, 2);
  expect(store.known(missionId)).toBeDefined();
});

test("a server without projects is never asked for one", async () => {
  const { store, request } = setup();
  store.sync(live(1, []));
  expect(store.snapshot().supported).toBe(false);
  await expect(store.call("missions.get", { id: missionId })).rejects.toThrow("too old");
  expect(request).not.toHaveBeenCalled();
});

test("an older row changes nothing, and a removed project goes", () => {
  const { store } = setup();
  store.sync(live(1));
  store.apply([row(5, 50)]);
  store.apply([row(4, 40)]);
  expect(store.snapshot().rows.get(missionId)?.data.updatedAt).toBe(50);
  store.apply([row(6, 60, true)]);
  expect(store.snapshot().rows.size).toBe(0);
});

test.each([true, false])(
  "only sends original values with mission-edits support (%s)",
  async (checked) => {
    const { store, request, reply } = setup();
    store.sync(live(1, checked ? [missionsFeature, "mission-edits"] : [missionsFeature]));
    const edit = { id: missionId, goal: "New" };
    const params = { ...edit, ifUnchanged: { goal: "Old" } };
    const saving = store.call("missions.update", params);
    expect(request).toHaveBeenCalledWith("missions.update", checked ? params : edit);
    await reply(10);
    await saving;
  },
);

test.each([
  { kept: undefined, before: "", sent: true },
  { kept: "", before: "", sent: true },
  { kept: "red", before: "red", sent: true },
  { kept: "red", before: "", sent: false },
  { kept: undefined, before: "red", sent: false },
])("the colour $kept against $before is sent: $sent", async ({ kept, before, sent }) => {
  const { store, request, replies } = setup();
  store.sync(live(1, [missionsFeature, "mission-edits", "mission-looks"]));
  store.apply([row(1, 10)]);
  store.follow(missionId);
  const { mission } = friends(1000).mission;
  const read = { ...mission, updatedAt: 10, ...(kept !== undefined && { color: kept }) };
  replies.shift()!({ outcome: "result", connection: 1, result: { mission: read } } as never);
  await flush();
  request.mockClear();
  const saving = store.call("missions.update", {
    id: missionId,
    color: "blue",
    ifUnchanged: { color: before },
  });
  if (!sent) await expect(saving).rejects.toMatchObject({ code: "conflict" });
  expect(request).toHaveBeenCalledTimes(sent ? 1 : 0);
});

test("colours are offered while the server announces them", () => {
  const { store } = setup();
  const heard = vi.fn();
  store.subscribe(heard);
  store.sync(live(1));
  expect(store.snapshot().hasLooks).toBe(false);
  heard.mockClear();
  store.sync(live(1, [missionsFeature, "mission-looks"]));
  expect(store.snapshot().hasLooks).toBe(true);
  expect(heard).toHaveBeenCalledOnce();
});

test("only a server that lets a person change threads is asked to", async () => {
  const { store, request, replies } = setup();
  const params = { id: missionId, thread: "t".repeat(22), resolved: true };
  store.sync(live(1, [missionsFeature, "mission-threads"]));
  await expect(store.call("missions.changeThread", params)).rejects.toThrow("too old");
  expect(request).not.toHaveBeenCalled();
  store.sync(live(2, [missionsFeature, "mission-threads", "mission-thread-edits"]));
  const changing = store.call("missions.changeThread", params);
  replies.shift()!({ outcome: "result", connection: 2, result: {} } as never);
  expect(await changing).toEqual({});
  expect(request).toHaveBeenCalledWith("missions.changeThread", params);
});

test("a change of the rules is undone where the server can, which is known without it", async () => {
  const { store, request } = setup();
  const params = { id: missionId, change: ruleChangeId };
  store.sync(live(1));
  expect(store.snapshot().undoesRules).toBe(false);
  await expect(store.call("missions.undoRules", params)).rejects.toThrow("too old");
  expect(request).not.toHaveBeenCalled();
  const able = live(2, [missionsFeature, "mission-rule-changes"]);
  store.sync(able);
  store.sync({ ...able, live: false });
  expect(store.missions()).toMatchObject({ undoesRules: true, connection: undefined });
  store.sync(live(3));
  expect(store.snapshot().undoesRules).toBe(false);
});

test("the projects without a server resolve threads and turn suggestions down", async () => {
  const id = missionId;
  const part = (key: string, session: string | null) => ({
    id: key.repeat(22),
    title: key,
    detail: "",
    state: "next",
    note: "",
    session,
    pullRequests: [],
    updatedAt: 1,
  });
  const { mission } = friends(1000).mission;
  const store = mockMissions([{ mission, parts: [part("a", "s"), part("b", null)] }]);
  const change = (key: string, edit: { resolved: boolean } | { dismissed: boolean }) =>
    store.call("missions.changeThread", { id, thread: key.repeat(22), ...edit });
  const states = async () =>
    (await store.call("missions.threads", { id })).threads.map(({ state }) => state);
  await change("a", { resolved: true });
  await change("b", { dismissed: true });
  expect(await states()).toEqual(["archived", "resolved"]);
  expect((await store.call("missions.get", { id })).parts).toHaveLength(1);
  expect(store.snapshot().rows.get(id)?.data).toMatchObject({ done: 1, total: 1 });
  await expect(change("a", { dismissed: true })).rejects.toThrow("cannot be changed");
  await expect(change("c", { resolved: true })).rejects.toThrow("cannot be changed");
  await change("a", { resolved: false });
  await change("b", { dismissed: false });
  await expect(change("b", { resolved: true })).rejects.toThrow("cannot be changed");
  expect(await states()).toEqual(["suggested", "idle"]);
});

test("only a server with suggestions is asked to start them or to change their task", async () => {
  const { store, request, replies } = setup();
  const thread = "t".repeat(22);
  const start = { id: missionId, threads: [thread] };
  const change = { id: missionId, thread, task: "Build it", ifUnchanged: "Build" };
  store.sync(live(1, [missionsFeature, "mission-threads", "mission-thread-edits"]));
  await expect(store.call("missions.startThreads", start)).rejects.toThrow("too old");
  await expect(store.call("missions.changeTask", change)).rejects.toThrow("too old");
  expect(request).not.toHaveBeenCalled();
  store.sync(live(2, [missionsFeature, "mission-threads", "mission-suggestions"]));
  const starting = store.call("missions.startThreads", start);
  const result = { threads: [{ id: thread, state: "queued" }] };
  replies.shift()!({ outcome: "result", connection: 2, result } as never);
  expect(await starting).toEqual(result);
  expect(request).toHaveBeenLastCalledWith("missions.startThreads", start);
  const changing = store.call("missions.changeTask", change);
  replies.shift()!({ outcome: "result", connection: 2, result: {} } as never);
  expect(await changing).toEqual({});
  expect(request).toHaveBeenLastCalledWith("missions.changeTask", change);
});

test("a thread keeps what the server says of its suggestion", () => {
  const { store } = setup();
  store.sync(live(1, [missionsFeature, "mission-threads", "mission-suggestions"]));
  const id = "t".repeat(22);
  const data = {
    mission: missionId,
    title: "Cart",
    state: "queued",
    since: 1,
    session: null,
    about: "Where people pay",
    origin: "coordinator",
    suggestion: { card: "c1", starting: true as const },
    resolvedAt: null,
    resolvedBy: null,
    createdAt: 1,
  } as const;
  store.apply([{ kind: "mission-thread", id, seq: 1, data }]);
  expect(store.snapshot().threads.get(id)?.suggestion).toEqual({ card: "c1", starting: true });
});

test("the projects without a server start suggestions and change their tasks", async () => {
  const id = missionId;
  const part = (key: string, session: string | null) => ({
    id: key.repeat(22),
    title: key,
    detail: `Do ${key}`,
    state: "next",
    note: "",
    session,
    pullRequests: [],
    updatedAt: 1,
  });
  const { mission } = friends(1000).mission;
  const store = mockMissions([
    { mission, parts: [part("a", null), part("b", null), part("c", "s")] },
  ]);
  const [a, b, c] = ["a", "b", "c"].map((key) => key.repeat(22)) as [string, string, string];
  const change = (thread: string, task: string, ifUnchanged?: string) =>
    store.call("missions.changeTask", { id, thread, task, ...(ifUnchanged && { ifUnchanged }) });
  await change(a, "Do a well", "Do a");
  await change(a, "Do a well", "Do a");
  await expect(change(a, "Other", "Do a")).rejects.toMatchObject({ code: "conflict" });
  await expect(change(c, "Other")).rejects.toMatchObject({ code: "not_allowed" });
  expect((await store.call("missions.get", { id })).parts[0]).toMatchObject({
    detail: "Do a well",
  });
  await store.call("missions.changeThread", { id, thread: b, dismissed: true });
  await expect(
    store.call("missions.startThreads", { id, threads: [a, "x".repeat(22)] }),
  ).rejects.toMatchObject({ code: "not_found" });
  expect(await store.call("missions.startThreads", { id, threads: [a, b, c] })).toEqual({
    threads: [
      { id: a, state: "queued" },
      { id: b, state: "queued" },
      { id: c, state: "idle" },
    ],
  });
  await expect(change(a, "Later")).rejects.toMatchObject({ code: "not_allowed" });
  const { threads } = await store.call("missions.threads", { id });
  expect(threads.find((one) => one.id === a)).toMatchObject({
    state: "queued",
    suggestion: { card: null },
  });
});

test("only a server that announces threads is asked for them", async () => {
  const { store, request, replies } = setup();
  store.sync(live(1));
  const params = { id: missionId };
  await expect(store.call("missions.threads", params)).rejects.toThrow("too old");
  expect(request).not.toHaveBeenCalled();
  store.sync(live(2, [missionsFeature, "mission-threads"]));
  const reading = store.call("missions.threads", params);
  const page = { threads: [], next: null };
  replies.shift()!({ outcome: "result", connection: 2, result: page } as never);
  expect(await reading).toEqual(page);
});

test("only a server that announces usage by thread is asked for it", async () => {
  const { store, request } = setup();
  store.sync(live(1, [missionsFeature, "mission-threads"]));
  const params = { id: missionId, thread: missionId };
  await expect(store.call("missions.usage", params)).rejects.toThrow("too old");
  expect(request).not.toHaveBeenCalled();
  store.sync(live(2, [missionsFeature, "mission-usage"]));
  void store.call("missions.usage", params);
  expect(request).toHaveBeenCalledWith("missions.usage", params);
});

test.each([
  ["missions.pause", { id: missionId, paused: true }, "mission-pause"],
  ["missions.goOn", { id: missionId, sessions: ["s"] }, "mission-pause"],
  ["missions.tellNews", { id: missionId }, "mission-pause"],
  ["missions.restartCoordinator", { id: missionId }, "mission-restart"],
  ["missions.update", { id: missionId, continueAfterLimit: false }, "mission-limits"],
  ["missions.update", { id: missionId, projectMessages: false }, "mission-messages"],
] as const)("%s is only sent to a server that announces it", async (method, params, feature) => {
  const { store, request } = setup();
  store.sync(live(1, [missionsFeature, "mission-threads"]));
  await expect(store.call(method, params)).rejects.toMatchObject({
    message: tooOld,
    code: "unknown_method",
  });
  expect(request).not.toHaveBeenCalled();
  store.sync(live(2, [missionsFeature, feature]));
  void store.call(method, params);
  expect(request).toHaveBeenCalledWith(method, params);
});

test("what a pause cut off and the news that waits come with the row, without a new reading", async () => {
  const { store, request, reply } = setup();
  store.sync(live(1));
  store.apply([row(1, 10)]);
  store.follow(missionId);
  await reply(10);
  const before = store.snapshot().rows.get(missionId)!;
  expect(before.data.cutOff).toBeUndefined();
  const data = { ...before.data, pausedAt: 5, cutOff: ["s"], newsWaiting: 2 };
  store.apply([{ kind: "mission", id: missionId, seq: 2, data }]);
  expect(store.snapshot().rows.get(missionId)?.data).toEqual(data);
  expect(request).toHaveBeenCalledOnce();
});

test("a sample project is paused, and what it cut off goes on after that", async () => {
  const { mission } = friends(1000);
  const cutOff = ["laptop", "invite"];
  const store = mockMissions([{ ...mission, cutOff, newsWaiting: 2 }]);
  const data = () => store.snapshot().rows.get(missionId)!.data;
  const pause = (paused: boolean) => store.call("missions.pause", { id: missionId, paused });
  expect(data()).toMatchObject({ pausedAt: null, cutOff, newsWaiting: 2 });
  const { mission: paused } = await pause(true);
  expect(data().pausedAt).toBe(paused.pausedAt);
  expect(await pause(true)).toEqual({ mission: paused });
  for (const method of ["missions.goOn", "missions.tellNews"] as const)
    await expect(store.call(method, { id: missionId })).rejects.toMatchObject({
      code: "project_paused",
    });
  await pause(false);
  await store.call("missions.goOn", { id: missionId, sessions: ["invite"] });
  await store.call("missions.tellNews", { id: missionId });
  expect(data()).toMatchObject({ pausedAt: null, cutOff: ["laptop"], newsWaiting: 0 });
  await store.call("missions.goOn", { id: missionId });
  expect(data().cutOff).toEqual([]);
});

test("a sample project says what its threads used, and the sums agree", async () => {
  const { mission } = friends(1000);
  const worker = { agent: "fake", model: null, thinkingLevel: null };
  const agents = { coordinator: { ...worker, model: "large" }, worker };
  const store = mockMissions([{ ...mission, mission: { ...mission.mission, ...agents } }]);
  const read = async (thread?: string) => {
    const report = await store.call("missions.usage", { id: missionId, thread });
    expect(missionMethods["missions.usage"].result.parse(report)).toEqual(report);
    const { totals, coordinator, threads, others } = report;
    for (const field of ["input", "output", "cacheRead", "cacheWrite", "turns"] as const)
      expect(
        [coordinator, ...threads, ...(others ? [others] : [])].reduce(
          (sum, figures) => sum + Number(figures[field]),
          0,
        ),
      ).toBe(totals[field]);
    for (const { models, ...figures } of [coordinator, ...threads])
      for (const field of ["input", "output", "cacheRead", "cacheWrite"] as const)
        expect(models.reduce((sum, { tokens }) => sum + Number(tokens![field]), 0)).toBe(
          figures[field],
        );
    return report;
  };
  const whole = await read();
  const started = mission.parts!.filter(({ session }) => session !== null);
  expect(whole.threads.map(({ id }) => id)).toEqual(started.map(({ id }) => id).reverse());
  expect(whole.others).toBeNull();
  const one = await read(started[0]!.id);
  expect(one.threads).toEqual([whole.threads.at(-1)]);
  expect(one.totals).toEqual(whole.totals);
  const planned = mission.parts!.find(({ session }) => session === null)!;
  expect((await read(planned.id)).threads).toMatchObject([{ id: planned.id, turns: 0 }]);
  await expect(read("x".repeat(22))).rejects.toThrow("No such project");
});

test("the titles of threads follow the directory", () => {
  const { store } = setup();
  store.sync(live(1));
  const thread = (seq: number, data: object) =>
    ({ kind: "mission-thread", id: "p", seq, data }) as Entity;
  store.apply([thread(2, { title: "Login" })]);
  store.apply([thread(1, { title: "Older" })]);
  expect(store.threadTitle("p")).toBe("Login");
  store.apply([thread(3, { removed: true })]);
  expect(store.threadTitle("p")).toBeUndefined();
  store.apply([thread(4, { title: "Back" })]);
  store.apply([], true);
  expect(store.threadTitle("p")).toBeUndefined();
});

test("a change of the files alone tells only those who show the files", () => {
  const { store } = setup();
  const withFiles = (seq: number, updatedAt: number, changedAt: number) => {
    const entity = row(seq, updatedAt);
    return { ...entity, data: { ...entity.data, library: { files: 1, changedAt } } } as Entity;
  };
  store.sync(live(1, [missionsFeature, missionLibraryFeature]));
  store.apply([withFiles(1, 10, 5)]);
  const shown = store.snapshot();
  const changed = vi.fn();
  const files = vi.fn();
  store.subscribe(changed);
  store.subscribeLibrary(files);
  store.apply([withFiles(2, 10, 6)]);
  expect(store.snapshot()).toBe(shown);
  expect(changed).not.toHaveBeenCalled();
  expect(files).toHaveBeenCalledOnce();
  expect(store.library(missionId)).toEqual({ files: 1, changedAt: 6 });
  store.apply([withFiles(1, 10, 4)]);
  expect(store.library(missionId)?.changedAt).toBe(6);
  store.apply([withFiles(3, 20, 6)]);
  expect(changed).toHaveBeenCalledOnce();
  expect(files).toHaveBeenCalledOnce();
  store.apply([row(4, 20, true)]);
  expect(store.library(missionId)).toBeUndefined();
});

test("files are asked for only from a server that keeps them, also while it is away", async () => {
  const { store, request } = setup();
  expect(supportedFeatures).toContain(missionLibraryFeature);
  store.sync(live(1));
  expect(store.snapshot().hasLibrary).toBe(false);
  await expect(store.call("missions.library", { id: missionId })).rejects.toThrow(/too old/);
  await expect(
    store.call("missions.libraryPin", { id: missionId, entry: missionId, pinned: true }),
  ).rejects.toThrow(/too old/);
  expect(request).not.toHaveBeenCalled();
  store.sync(live(2, [missionsFeature, missionLibraryFeature]));
  void store.call("missions.library", { id: missionId });
  expect(request).toHaveBeenCalledOnce();
  store.sync({ ...live(2), live: false });
  expect(store.snapshot().hasLibrary).toBe(true);
});

const thread = (seq: number, title: string | null, id = "t1") =>
  ({
    kind: "mission-thread",
    id,
    seq,
    data: title === null ? { removed: true } : { mission: missionId, title, state: "idle" },
  }) as Entity;

test("the threads are kept as the server names them", () => {
  const { store } = setup();
  const titles = () => [...store.snapshot().threads.values()].map((one) => one.title);
  store.sync(live(1));
  store.apply([row(1, 10), thread(2, "Window"), thread(3, "Door", "t2")]);
  expect(titles()).toEqual(["Window", "Door"]);
  store.apply([thread(5, "Wide window")]);
  store.apply([thread(4, "Old window")]);
  expect(titles()).toEqual(["Wide window", "Door"]);
  store.sync({ ...live(1), live: false });
  expect(titles()).toEqual(["Wide window", "Door"]);
  store.apply([thread(6, null)]);
  expect(titles()).toEqual(["Door"]);
  store.apply([row(9, 20)], true);
  expect(titles()).toEqual([]);
});

test("many threads at once are told once, and leave the projects as they were", () => {
  const { store } = setup();
  store.sync(live(1));
  store.apply([row(1, 10)]);
  const told = vi.fn();
  store.subscribe(told);
  const before = store.missions();
  store.apply([thread(2, "Window"), thread(3, "Door", "t2"), thread(4, "Roof", "t3")]);
  expect(told).toHaveBeenCalledTimes(1);
  expect(store.missions()).toBe(before);
  store.apply([thread(2, "Window")]);
  expect(told).toHaveBeenCalledTimes(1);
  store.apply([row(5, 20)]);
  expect(store.missions()).not.toBe(before);
});

const agents = { coordinator: { agent: "claudecode", model: null, thinkingLevel: null } };
const named = { title: "Kites", icon: "", ...agents, worker: agents.coordinator };

test("only a server that takes a name alone is asked for a project without the rest", async () => {
  const { store, request } = setup();
  store.sync(live(1));
  for (const given of [{}, { goal: "Sell kites." }, { folders: ["api"] }])
    await expect(store.call("missions.create", { ...named, ...given })).rejects.toThrow("too old");
  expect(request).not.toHaveBeenCalled();
  void store.call("missions.create", { ...named, goal: "Sell kites.", folders: ["api"] });
  store.sync(live(1, [missionsFeature, missionNamesFeature]));
  void store.call("missions.create", named);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith("missions.create", named);
});

test("a project that was made is known at once, and is coming until it is listed", async () => {
  const { store, reply } = setup();
  store.sync(live(1, [missionsFeature, missionNamesFeature]));
  const making = store.call("missions.create", named);
  await reply(10);
  await making;
  expect(store.mission(missionId)?.updatedAt).toBe(10);
  expect(store.isComing(missionId)).toBe(true);
  store.apply([row(1, 10)]);
  expect(store.isComing(missionId)).toBe(false);
  store.apply([row(2, 10, true)]);
  expect(store.isComing(missionId)).toBe(false);
});

test("the last word on looks and names stays while the computer is away", () => {
  const { store } = setup();
  store.sync(live(1, [missionsFeature, missionNamesFeature, missionLooksFeature]));
  store.sync({ ...live(1), live: false });
  expect(store.snapshot()).toMatchObject({ hasLooks: true, takesOnlyNames: true });
  store.sync(live(2));
  expect(store.snapshot()).toMatchObject({ hasLooks: false, takesOnlyNames: false });
});

test("the last word on suggestions stays while the computer is away", () => {
  const { store } = setup();
  const starts = () => store.snapshot().startsThreads;
  store.sync(live(1));
  expect(starts()).toBe(false);
  store.sync(live(1, [missionsFeature, missionSuggestionsFeature]));
  expect(starts()).toBe(true);
  store.sync({ ...live(1), live: false });
  expect(starts()).toBe(true);
  store.sync(live(2));
  expect(starts()).toBe(false);
});

test("sessions move in and out only where the server says so, which is known without it", async () => {
  const { store, request, replies } = setup();
  const into = { id: missionId, session: "mine" };
  const out = { id: missionId, thread: "t".repeat(22) };
  const known = () => {
    const { movesSessions, hasUsage } = store.snapshot();
    return [movesSessions, hasUsage];
  };
  store.sync(live(1));
  expect(known()).toEqual([false, false]);
  await expect(store.call("missions.addSession", into)).rejects.toThrow("too old");
  await expect(store.call("missions.takeOut", out)).rejects.toThrow("too old");
  expect(request).not.toHaveBeenCalled();
  const features = [missionsFeature, missionMovesFeature, missionUsageFeature];
  store.sync(live(2, features));
  expect(known()).toEqual([true, true]);
  const moving = store.call("missions.addSession", { ...into, lowerMode: true });
  replies.shift()!({ outcome: "result", connection: 2, result: { thread: out.thread } } as never);
  expect(await moving).toEqual({ thread: out.thread });
  const leaving = store.call("missions.takeOut", out);
  expect(request.mock.calls).toEqual([
    ["missions.addSession", { ...into, lowerMode: true }],
    ["missions.takeOut", out],
  ]);
  replies.shift()!({ outcome: "result", connection: 2, result: {} } as never);
  expect(await leaving).toEqual({});
  store.sync({ ...live(2, features), live: false });
  expect(known()).toEqual([true, true]);
  store.sync(live(3));
  expect(known()).toEqual([false, false]);
});

test("a sample project takes a session in and lets it out again", async () => {
  const { mission } = friends(1000);
  const rows = new Map<string, SampleSession>([
    ["chat", { title: "Chat", mode: "ask", mission: { id: missionId } }],
    ["mine", { title: "Tidy the settings", mode: "auto" }],
  ]);
  const store = mockMissions([mission], undefined, undefined, undefined, {
    find: (session) => rows.get(session),
    change: (session, fields) => void rows.set(session, { ...rows.get(session)!, ...fields }),
  });
  const into = { id: missionId, session: "mine" };
  await expect(store.call("missions.addSession", into)).rejects.toMatchObject({
    code: "mode_too_high",
  });
  expect(rows.get("mine")).toEqual({ title: "Tidy the settings", mode: "auto" });
  const { thread } = await store.call("missions.addSession", { ...into, lowerMode: true });
  expect(rows.get("mine")).toMatchObject({ mode: "ask", mission: { id: missionId, part: thread } });
  expect(store.snapshot().threads.get(thread)).toMatchObject({
    title: "Tidy the settings",
    origin: "moved",
  });
  expect(await store.call("missions.addSession", into)).toEqual({ thread });
  const began = mission.parts![0]!.id;
  await expect(
    store.call("missions.takeOut", { id: missionId, thread: began }),
  ).rejects.toMatchObject({ code: "not_allowed" });
  await store.call("missions.takeOut", { id: missionId, thread });
  expect(await store.call("missions.takeOut", { id: missionId, thread })).toEqual({});
  expect(rows.get("mine")!.mode).toBe("ask");
  expect(rows.get("mine")!.mission).toBeUndefined();
  expect(store.snapshot().threads.has(thread)).toBe(false);
  await store.call("missions.pause", { id: missionId, paused: true });
  await expect(store.call("missions.addSession", into)).rejects.toMatchObject({
    code: "project_paused",
  });
});

test("the sample answers a name as a server does", async () => {
  const store = mockMissions();
  const { mission } = await store.call("missions.create", named);
  expect(missionSchema.parse(mission)).toMatchObject({
    goal: "Kites",
    endless: true,
    standIn: ["goal", "folder"],
    opening: "waits",
  });
  const { id } = mission;
  const renamed = await store.call("missions.update", { id, title: "Boats", folders: ["api"] });
  expect(renamed.mission).toMatchObject({ goal: "Boats", folders: [...mission.folders, "api"] });
  const given = await store.call("missions.update", { id, goal: "Sell boats." });
  expect(given.mission).toMatchObject({ goal: "Sell boats.", standIn: ["folder"] });
  const whole = { ...named, goal: "Sell kites.", folders: ["api"] };
  const older = await store.call("missions.create", whole);
  expect(older.mission).not.toHaveProperty("standIn");
  expect(older.mission.opening).toBe("waits");
  const first = await mockMissions().call("missions.create", { ...named, goal: "Sell kites." });
  expect(first.mission).toMatchObject({ standIn: ["folder"], opening: "begins", endless: false });
});

test("an own change shows at once, and the project is read again all the same", async () => {
  const { store, request, replies, reply } = setup();
  store.sync(live(1));
  store.apply([row(1, 10)]);
  store.follow(missionId);
  await reply(10);
  const before = store.known(missionId)!;
  const change = store.call("missions.update", { id: missionId, title: "Mine" });
  const mission = { ...before.mission, title: "Mine", updatedAt: 30 };
  replies.shift()!({ outcome: "result", connection: 1, result: { mission } } as never);
  await change;
  expect(store.known(missionId)).toEqual({ ...before, mission });
  expect(store.known(missionId)).toBe(store.known(missionId));
  store.apply([row(2, 30)]);
  expect(request).toHaveBeenCalledTimes(3);
  await reply(20);
  expect(store.known(missionId)?.mission.title).toBe("Mine");
  await reply(30);
  expect(store.known(missionId)?.mission.title).toBe(before.mission.title);
});

test("a server says whether it keeps removed files, and that stays known while it is away", () => {
  const { store } = setup();
  store.sync(live(1));
  expect(store.snapshot().keepsFiles).toBe(false);
  store.sync(live(1, [missionsFeature, missionKeptFilesFeature]));
  expect(store.snapshot().keepsFiles).toBe(true);
  store.apply([row(1, 10)]);
  store.sync({ ...live(1), live: false, state: { ...connectedState(0), state: "lost" } } as never);
  expect(store.snapshot().keepsFiles).toBe(true);
});
