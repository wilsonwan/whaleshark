import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { MissionError, type Missions, type SessionSource } from "../../sessions";
import { moveIn, problemOf, projectMaker } from "./move-in";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function computer() {
  const listeners = new Set<() => void>();
  const threads = new Map<string, object>();
  const sessions = [{ id: "mars/one", machine: "mars", mission: undefined as object | undefined }];
  const rows = new Map<
    string,
    { id: string; data: { title: string; archivedAt: number | null } }
  >();
  let parts: { id: string }[] | undefined;
  let isOutdated = false;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const call = vi.fn(async (method: string, params: object): Promise<object> => {
    if (method === "missions.addSession") return { thread: "t" };
    return { mission: { id: "made", ...params } };
  });
  const missions = {
    call,
    subscribe,
    follow: () => () => {},
    snapshot: () => ({ threads, rows }),
    known: () => parts && { parts },
    isOutdated: () => isOutdated,
  } as unknown as Missions;
  const source = {
    missions,
    subscribe,
    getState: () => ({ sessions }),
  } as unknown as SessionSource;
  return {
    source,
    missions,
    call,
    rows,
    listeners,
    read: (own: { id: string }[], outdated: boolean) => ((parts = own), (isOutdated = outdated)),
    list: () => threads.set("t", {}),
    join: () => (sessions[0]!.mission = { id: "m", part: "t" }),
    tell: () => listeners.forEach((listener) => listener()),
  };
}

const one = { id: "mars/one", machine: "mars" };

async function isSettled(promise: Promise<unknown>) {
  const none = {};
  await vi.advanceTimersByTimeAsync(0);
  return (await Promise.race([promise, Promise.resolve(none)])) !== none;
}

describe("moving in", () => {
  test("is over once the project lists the thread and the session belongs to it", async () => {
    const { source, call, read, list, join, tell, listeners } = computer();
    read([], false);
    const moved = moveIn(source, "m", one, false);
    expect(await isSettled(moved)).toBe(false);
    expect(call).toHaveBeenCalledWith("missions.addSession", { id: "m", session: "one" });
    list();
    join();
    tell();
    expect(await isSettled(moved)).toBe(false);
    read([], true);
    tell();
    expect(await isSettled(moved)).toBe(true);
    expect(await moved).toBe("t");
    expect(listeners.size).toBe(0);
  });

  test("waits no longer than two seconds", async () => {
    const { source, listeners } = computer();
    const moved = moveIn(source, "m", one, true);
    await vi.advanceTimersByTimeAsync(1900);
    expect(await isSettled(moved)).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(await moved).toBe("t");
    expect(listeners.size).toBe(0);
  });
});

test("a lost answer leaves open whether the session moved, a connection that is away does not", () => {
  expect(problemOf(new MissionError("The connection was lost.", "lost")).text).toContain(
    "may have moved already",
  );
  expect(problemOf(new MissionError("Disconnected.", "lost")).text).toBe("Disconnected.");
});

test("a project whose answer was lost is found by its name, among those that are new", async () => {
  const { missions, call, rows } = computer();
  const params = { title: "Kites", icon: "" } as Parameters<ReturnType<typeof projectMaker>>[0];
  rows.set("older", { id: "older", data: { title: "Kites", archivedAt: null } });
  const make = projectMaker(missions);
  call.mockRejectedValueOnce(new MissionError("The connection was lost.", "lost"));
  await expect(make(params)).rejects.toThrow("lost");
  rows.set("new", { id: "new", data: { title: "Kites", archivedAt: null } });
  expect(await make(params)).toBe("new");
  expect(await make(params)).toBe("new");
  expect(call).toHaveBeenCalledTimes(1);
});

test("a definite refusal does not let a different project of the same name take the session", async () => {
  const { missions, call, rows } = computer();
  const params = { title: "Kites", icon: "" } as Parameters<ReturnType<typeof projectMaker>>[0];
  const make = projectMaker(missions);
  call.mockRejectedValueOnce(new MissionError("The disk is full.", "storage_full"));
  await expect(make(params)).rejects.toThrow("full");
  rows.set("other", { id: "other", data: { title: "Kites", archivedAt: null } });
  expect(await make(params)).toBe("made");
  expect(call).toHaveBeenCalledTimes(2);
});
