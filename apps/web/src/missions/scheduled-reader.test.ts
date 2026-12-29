import type { Schedule } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { connectedState, fakeServer, flush, result, sessionEntity, sourceOf } from "../test/server";
import { automation, automationRow, continues, madeBy } from "../test/schedules";
import type { ProjectSessions } from "./project-schedules";
import { createScheduledReader } from "./scheduled-reader";

const connected = (connection: number) => connectedState(connection, "1", ["schedule-checks"]);
const project: ProjectSessions = { project: "p", ids: new Set(["chat"]), whole: (id) => id };
const other: ProjectSessions = { project: "q", ids: new Set(["bed"]), whole: (id) => id };
const idOf = (index: number) => String(index).padStart(22, "0");
const mine = automation({ id: idOf(0), createdBy: madeBy("chat") });
const foreign = (index: number, fields: Partial<Schedule> = {}) =>
  automation({ id: idOf(index), target: continues("mine"), ...fields });

async function begin(given: readonly Schedule[] = [mine, foreign(1)]) {
  const fake = fakeServer(connected(1));
  const source = sourceOf(fake);
  await flush();
  const entities = [sessionEntity("chat", 1), ...given.map((one) => automationRow(one))];
  fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities });
  await flush();
  const store = source.schedules!;
  const reader = createScheduledReader(store);
  const all = new Map(given.map((one) => [one.id, one]));
  const asked = () =>
    fake.requests
      .filter(({ method }) => method === "schedules.get")
      .map(({ params }) => (params as { id: string }).id);
  let seq = 1;
  const answer = async (connection = 1) => {
    const schedule = all.get(asked()[0]!)!;
    fake.replyTo("schedules.get", result({ schedule }, connection));
    await flush();
  };
  const answerAll = async (connection = 1) => {
    while (asked().length) await answer(connection);
  };
  const fail = async (isTimeout = false) => {
    fake.replyTo(
      "schedules.get",
      isTimeout
        ? { outcome: "failure", reason: "timeout" }
        : { outcome: "error", code: "internal", message: "The disk is full." },
    );
    await flush();
  };
  const change = async (
    schedule: Schedule,
    lastRun: Parameters<typeof automationRow>[2] = null,
  ) => {
    all.set(schedule.id, schedule);
    fake.changed(1, "e", seq, ++seq, [automationRow(schedule, seq, lastRun)]);
    await flush();
  };
  const remove = async (id: string) => {
    fake.changed(1, "e", seq, ++seq, [{ kind: "schedule", id, seq, data: { removed: true } }]);
    await flush();
  };
  return { fake, reader, asked, answer, answerAll, fail, change, remove };
}

const namesOf = ({ items }: { items: readonly { value: Schedule }[] }) =>
  items.map(({ value }) => value.name);

test("nothing is read until somebody listens, and then each once and four at a time", async () => {
  const given = Array.from({ length: 100 }, (_, index) => (index ? foreign(index) : mine));
  const { reader, asked, answer, answerAll } = await begin(given);
  expect(reader.of(project)).toMatchObject({ state: "reading", items: [] });
  expect(asked()).toEqual([]);
  const listener = vi.fn();
  const stop = reader.subscribe(listener);
  const stopSecond = reader.subscribe(vi.fn());
  const seen = new Set<string>();
  while (asked().length) {
    expect(asked().length).toBeLessThanOrEqual(4);
    expect(seen.has(asked()[0]!)).toBe(false);
    seen.add(asked()[0]!);
    await answer();
  }
  expect(seen.size).toBe(100);
  expect(namesOf(reader.of(project))).toEqual([mine.name]);
  stop();
  stopSecond();
  reader.subscribe(listener);
  await answerAll();
  expect(asked()).toEqual([]);
});

test("it stops when nobody listens any more", async () => {
  const { reader, asked, answer } = await begin(
    Array.from({ length: 10 }, (_, index) => foreign(index)),
  );
  const stop = reader.subscribe(vi.fn());
  expect(asked()).toHaveLength(4);
  stop();
  for (let left = asked().length; left > 0; left--) await answer();
  expect(asked()).toEqual([]);
});

test("each project has its own, and the same object while nothing of it changes", async () => {
  const bed = foreign(2, { name: "Water", target: continues("bed") });
  const { reader, answer, answerAll, change, remove } = await begin([mine, foreign(1), bed]);
  reader.subscribe(vi.fn());
  await answer();
  const before = reader.of(project);
  await answerAll();
  expect(reader.of(project)).toBe(before);
  expect(namesOf(before)).toEqual([mine.name]);
  expect(namesOf(reader.of(other))).toEqual(["Water"]);

  await change(foreign(1), { outcome: "sent", at: 5 });
  await change(foreign(1, { name: "Another name", updatedAt: 2 }));
  expect(reader.of(project)).toBe(before);
  await answerAll();
  await change(foreign(3));
  await answerAll();
  await remove(idOf(3));
  expect(reader.of(project)).toBe(before);

  await change({ ...mine, enabled: false });
  expect(reader.of(project)).not.toBe(before);
});

test("a new automation of somebody else leaves an empty project as it is", async () => {
  const { reader, answerAll, change } = await begin([foreign(1)]);
  reader.subscribe(vi.fn());
  await answerAll();
  const before = reader.of(project);
  expect(before).toEqual({ items: [], state: "read", hasFailed: false });
  await change(foreign(2));
  expect(reader.of(project)).toBe(before);
  await answerAll();
  expect(reader.of(project)).toBe(before);
});

test("a changed automation shows what was read last until the new details are there", async () => {
  const { reader, asked, answer, answerAll, change } = await begin();
  reader.subscribe(vi.fn());
  await answerAll();
  await change({ ...mine, name: "Check it all", nextDueAt: 9, updatedAt: 2 });
  expect(asked()).toEqual([mine.id]);
  expect(namesOf(reader.of(project))).toEqual([mine.name]);
  expect(reader.of(project).items[0]!.row.data.nextDueAt).toBe(9);
  await answer();
  expect(namesOf(reader.of(project))).toEqual(["Check it all"]);
});

test("a run is no reason to read an automation again", async () => {
  const { reader, asked, answerAll, change } = await begin();
  reader.subscribe(vi.fn());
  await answerAll();
  await change(mine, { outcome: "sent", at: 5 });
  expect(asked()).toEqual([]);
  expect(reader.of(project).items[0]!.row.data.lastRun).toEqual({ outcome: "sent", at: 5 });
});

test("one that could not be read is asked for again only by the person or after a change", async () => {
  const { reader, asked, answer, fail, change } = await begin([foreign(1)]);
  const stop = reader.subscribe(vi.fn());
  await fail(true);
  expect(reader.of(project)).toEqual({ items: [], state: "read", hasFailed: true });
  stop();
  reader.subscribe(vi.fn());
  expect(asked()).toEqual([]);

  reader.retry();
  expect(reader.of(project).state).toBe("reading");
  expect(asked()).toHaveLength(1);
  await fail();
  await change(foreign(1, { updatedAt: 2 }));
  expect(asked()).toHaveLength(1);
  await answer();
  expect(reader.of(project)).toEqual({ items: [], state: "read", hasFailed: false });
});

test("without a connection the last ones stay, and what failed is read after it returns", async () => {
  const { fake, reader, asked, answer, answerAll, fail } = await begin();
  reader.subscribe(vi.fn());
  await answer();
  await fail();
  expect(reader.of(project)).toMatchObject({ state: "read", hasFailed: true });
  fake.setState({ state: "connecting", machine: "local", socket: "demo" });
  await flush();
  expect(reader.of(project)).toMatchObject({ state: "read", hasFailed: false });
  expect(namesOf(reader.of(project))).toEqual([mine.name]);
  expect(reader.of(other)).toMatchObject({ state: "offline", items: [] });
  expect(asked()).toEqual([]);

  fake.setState(connected(2));
  await flush();
  fake.subscribed(2, { epoch: "e", seq: 1, reset: false, entities: [] });
  await flush();
  expect(asked()).toEqual([idOf(1)]);
  await answerAll(2);
  expect(reader.of(project)).toMatchObject({ state: "read", hasFailed: false });
});

test("a server that begins anew does not take away what is shown", async () => {
  const { fake, reader, asked, answerAll } = await begin();
  reader.subscribe(vi.fn());
  await answerAll();
  fake.setState(connected(2));
  await flush();
  const entities = [mine, foreign(1)].map((one) => automationRow(one));
  fake.subscribed(2, { epoch: "new", seq: 1, reset: true, entities });
  await flush();
  expect(asked()).toHaveLength(2);
  expect(namesOf(reader.of(project))).toEqual([mine.name]);
  await answerAll(2);
  expect(namesOf(reader.of(project))).toEqual([mine.name]);
});

test("a server that is too old has none", async () => {
  const { fake, reader } = await begin();
  reader.subscribe(vi.fn());
  fake.setState(connectedState(2));
  await flush();
  fake.subscribed(2, { epoch: "e", seq: 1, reset: false, entities: [] });
  await flush();
  expect(reader.of(project)).toEqual({ items: [], state: "old", hasFailed: false });
});
