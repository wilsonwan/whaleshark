import { expect, test, vi } from "vite-plus/test";
import { missionsFeature, type Entity } from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop";
import { flush, connectedState } from "../test/server";
import { friends, missionId } from "../test/missions";
import { createMissions, type MissionDetail, type MissionMethod } from "./mission-store";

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
