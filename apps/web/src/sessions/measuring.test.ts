import { readTrace, type Entity, type RecordEntry } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { connectedState, fakeServer, machine, result, type FakeServer } from "../test/server";
import { createServerSource } from "./server-source";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function live(features: string[]) {
  const fake = fakeServer(connectedState(1, "2.0.0", features));
  const source = createServerSource(fake.server);
  await flush();
  const entities: Entity[] = [machine("forge", 1)];
  fake.replyTo("directory.subscribe", result({ epoch: "e1", seq: 1, reset: true, entities }));
  await flush();
  return { fake, source };
}

const listener = { item: () => {}, reload: () => {} };
const page = { epoch: "e1", seq: 1, reset: true, items: [], older: false };
const added = (fake: FakeServer) =>
  fake.requests
    .filter(({ method }) => method === "record.add")
    .flatMap(({ params }) => (params as { entries: RecordEntry[] }).entries);
const traceOf = (fake: FakeServer, wanted: string) => {
  const request = fake.requests.findLast(({ method }) => method === wanted);
  return readTrace((request?.options as { trace?: string } | undefined)?.trace);
};

test("opening a session is measured until it is there, as one trace with its call", async () => {
  const { fake, source } = await live(["record"]);
  const leave = source.subscribeTimeline("s1", listener);
  const id = traceOf(fake, "timeline.subscribe");
  expect(id).toBeDefined();
  fake.replyTo("timeline.subscribe", result(page));
  await vi.waitFor(() => expect(added(fake)).toHaveLength(1));
  expect(added(fake)).toMatchObject([{ ...id, operation: "app_open_session", session: "s1" }]);
  expect(added(fake)[0]).not.toHaveProperty("error");
  leave();
  source.subscribeTimeline("s2", listener)();
  await flush();
  fake.replyTo("record.add", result({}));
  await flush();
  expect(added(fake).at(-1)).toMatchObject({ session: "s2", cancelled: true });
});

test("sending is measured until the server took it or refused it", async () => {
  const { fake, source } = await live(["record"]);
  const sent = source.send("s1", "zebrafish", "start");
  const id = traceOf(fake, "sessions.send");
  fake.replyTo("sessions.send", { outcome: "error", code: "limit_reached", message: "zebrafish" });
  await sent;
  expect(added(fake)).toMatchObject([{ ...id, operation: "app_send", error: "limit_reached" }]);
  expect(JSON.stringify(added(fake))).not.toContain("zebrafish");
});

test("an older server gets no trace and no measures", async () => {
  const { fake, source } = await live([]);
  source.subscribeTimeline("s1", listener);
  expect(traceOf(fake, "timeline.subscribe")).toBeUndefined();
  fake.replyTo("timeline.subscribe", result(page));
  await flush();
  expect(added(fake)).toEqual([]);
});
