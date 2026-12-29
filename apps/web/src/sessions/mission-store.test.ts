import { expect, test, vi } from "vite-plus/test";
import {
  missionLibraryFeature,
  missionMethods,
  missionsFeature,
  supportedFeatures,
  type Entity,
} from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop";
import { flush, connectedState } from "../test/server";
import { friends, missionId } from "../test/missions";
import { createMissions, type MissionDetail, type MissionMethod } from "./mission-store";
import { mockMissions } from "./mock-missions";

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
