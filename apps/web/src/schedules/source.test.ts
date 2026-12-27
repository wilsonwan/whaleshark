import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { flush, result } from "../test/server";
import { timelineItem } from "../sessions";
import { connected, id, run, sample, setup, summary } from "./fixtures";
import { mergeRuns, uncertain, updateAdvice } from "./source";
import { mockSchedules } from "./mock";
import { session } from "../test/sessions";
const signal = new AbortController().signal;
test("a hundred rows share four read slots, keep what was read and stop on leaving", async () => {
  const rows = Array.from({ length: 101 }, (_, n) => summary(1, String(n).padStart(22, "0")));
  const { fake, store, requests } = await setup(rows);
  const current = [...store.snapshot().rows.values()];
  expect(current).toHaveLength(100);
  const controller = new AbortController();
  const reads = current.map((row) => store.detail(row, controller.signal));
  const done = Promise.allSettled(reads);
  expect(store.detail(current[0]!, controller.signal)).toBe(reads[0]);
  expect(requests()).toHaveLength(4);
  fake.replyTo("schedules.get", result({ schedule: { ...sample, id: current[0]!.id } }));
  const detail = await reads[0]!;
  expect(detail.waiting).toBe(false);
  expect(detail.prompt).toBe(sample.prompt);
  expect(detail.check).toEqual(sample.check);
  expect(store.known(current[0]!.id)).toBe(detail);
  expect(requests()).toHaveLength(4);
  controller.abort();
  for (const _ of requests()) fake.replyTo("schedules.get", result({ schedule: sample }));
  expect((await done).filter((x) => x.status === "fulfilled")).toHaveLength(1);
  expect(requests()).toEqual([]);
});
test("either reader can retry a shared automation read after a timeout", async () => {
  const { fake, store, requests } = await setup();
  const row = store.snapshot().rows.get(id)!;
  const controller = new AbortController();
  const first = store.detail(row, controller.signal);
  expect(store.detail(row, signal)).toBe(first);
  fake.replyTo("schedules.get", { outcome: "failure", reason: "timeout" });
  await expect(first).rejects.toMatchObject({ code: "lost" });
  controller.abort();
  const retry = store.detail(row, new AbortController().signal);
  expect(requests().map((request) => request.method)).toEqual(["schedules.get"]);
  fake.replyTo("schedules.get", result({ schedule: sample }));
  await expect(retry).resolves.toMatchObject(sample);
});
test("an automation is read again only after a change to it or a new connection", async () => {
  const { fake, store, requests } = await setup();
  const row = () => store.snapshot().rows.get(id)!;
  const first = store.detail(row(), signal);
  fake.replyTo("schedules.get", result({ schedule: sample }));
  const detail = await first;
  const ran = summary(2);
  ran.data.lastRun = { outcome: "no-work", at: 5 };
  fake.changed(1, "e", 1, 2, [ran]);
  await expect(store.detail(row(), signal)).resolves.toBe(detail);
  expect(requests()).toEqual([]);
  const edited = summary(3);
  edited.data.updatedAt = 3;
  fake.changed(1, "e", 2, 3, [edited]);
  const second = store.detail(row(), signal);
  expect(requests()).toHaveLength(1);
  fake.replyTo("schedules.get", result({ schedule: { ...sample, updatedAt: 3, name: "New" } }));
  expect((await second).name).toBe("New");
  fake.setState(connected(2));
  fake.subscribed(2, { epoch: "e", seq: 3, reset: false, entities: [] });
  await flush();
  void store.detail(row(), signal).catch(() => {});
  expect(requests()).toHaveLength(1);
});
test("equal times, catch-up, removal and reset supersede outstanding replies", async () => {
  const { fake, source, store } = await setup();
  expect(source.getState()?.sessions[0]?.schedule).toBe(id);
  const row = () => store.snapshot().rows.get(id)!;
  const initial = row();
  const read = store.get(initial, signal);
  fake.changed(1, "e", 1, 2, [summary(2)]);
  expect(row()).not.toBe(initial);
  fake.replyTo("schedules.get", result({ schedule: sample }));
  await expect(read).rejects.toThrow("changed");
  await expect(store.write(initial, "schedules.delete", { id })).rejects.toThrow("changed");
  const runs = store.runs(row(), signal);
  fake.changed(1, "e", 2, 3, [{ kind: "schedule", seq: 3, id, data: { removed: true } }]);
  fake.replyTo("schedules.runs", result({ runs: [], more: false }));
  await expect(runs).rejects.toThrow("changed");
  expect(row()).toBeUndefined();
  fake.setState(connected(2));
  fake.subscribed(2, { epoch: "e", seq: 4, reset: false, entities: [summary(4)] });
  await flush();
  expect(row().seq).toBe(4);
  fake.setState(connected(3));
  fake.subscribed(3, { epoch: "next", seq: 0, reset: true, entities: [] });
  await flush();
  expect(row()).toBeUndefined();
});
test("a connection replacement leaves a write uncertain and never replays it", async () => {
  const { fake, store, requests } = await setup();
  const row = store.snapshot().rows.get(id)!;
  const action = store.write(row, "schedules.runNow", { id });
  await expect(store.write(row, "schedules.runNow", { id })).rejects.toThrow("busy");
  fake.setState(connected(2));
  fake.subscribed(2, { epoch: "e", seq: 1, reset: false, entities: [] });
  await flush();
  expect(store.snapshot().notice).toBe(uncertain);
  expect(requests()).toHaveLength(1);
  fake.replyTo("schedules.runNow", result({ run: run(1) }));
  await expect(action).rejects.toThrow(uncertain);
  expect(requests()).toHaveLength(0);
});
test("old servers reject writes and unknown methods give update advice", async () => {
  const { store, requests } = await setup(undefined, true);
  await expect(
    store.write(store.snapshot().rows.get(id), "schedules.delete", { id }),
  ).rejects.toThrow(updateAdvice);
  expect(requests()).toEqual([]);
  const live = await setup();
  const read = live.store.get(live.store.snapshot().rows.get(id)!, signal);
  live.fake.replyTo("schedules.get", { outcome: "error", code: "unknown_method", message: "old" });
  await expect(read).rejects.toThrow(updateAdvice);
  expect(live.store.snapshot().old).toBe(true);
});
test("history merges outcomes by id and caps at 200", () => {
  const merged = mergeRuns(
    Array.from({ length: 200 }, (_, n) => run(n)),
    [run(200), { ...run(199), outcome: "failed" }],
  );
  expect(merged).toHaveLength(200);
  expect(merged[0]).toEqual(run(200));
  expect(merged[1]?.outcome).toBe("failed");
  expect(merged.at(-1)).toEqual(run(1));
});

test("a schedule read rejects a different returned id", async () => {
  const { store, fake } = await setup();
  const read = store.get(store.snapshot().rows.get(id)!, signal);
  fake.replyTo("schedules.get", result({ schedule: { ...sample, id: "b".repeat(22) } }));
  await expect(read).rejects.toThrow("Unexpected automation");
});
test("a message keeps what sent it and its sender independently", () => {
  const item = {
    id: "1",
    seq: 1,
    time: 1,
    rev: 1,
    kind: "user" as const,
    text: "hi",
    automatic: "schedule" as const,
    automaticId: id,
    from: { session: "s" },
  };
  expect(timelineItem(item)).toMatchObject(item);
});
test("a completion summary arriving before the starting reply wins", async () => {
  const { store, fake } = await setup();
  const request = store.write(store.snapshot().rows.get(id), "schedules.runNow", { id });
  const done = summary(2);
  done.data.lastRun = { at: 1, outcome: "sent" };
  fake.changed(1, "e", 1, 2, [done]);
  fake.replyTo("schedules.runNow", result({ run: run(1) }));
  await request;
  expect(store.snapshot().starting.has(id)).toBe(false);
});

test("sample automations refuse a stale edit in the same millisecond", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  onTestFinished(() => clock.mockRestore());
  const store = mockSchedules(session("s"));
  const row = () => [...store.snapshot().rows.values()][0]!;
  const edit = { id: row().id, ifUpdatedAt: row().data.updatedAt };
  await store.write(row(), "schedules.update", { ...edit, name: "Second" });
  await expect(
    store.write(row(), "schedules.update", { ...edit, name: "Third" }),
  ).rejects.toMatchObject({ code: "conflict" });
});
