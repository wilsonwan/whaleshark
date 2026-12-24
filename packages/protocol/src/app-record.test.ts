import { expect, test } from "vite-plus/test";
import { AppRecord, maxKeptEntries } from "./app-record.ts";
import { ClientConnection } from "./client.ts";
import { encodeMessage, parseMessage } from "./messages.ts";
import { recordMethods, type RecordEntry } from "./record.ts";
import { formatTrace, newTrace, readTrace } from "./trace.ts";

const trace = "4bf92f3577b34da6a3ce929d0e0e4736";
const span = "00f067aa0ba902b7";

test("a trace reads back as it was written", () => {
  expect(formatTrace({ trace, span })).toBe(`00-${trace}-${span}-01`);
  const made = newTrace();
  expect(readTrace(formatTrace(made))).toEqual(made);
  expect(newTrace(made).trace).toBe(made.trace);
  expect(newTrace(made).span).not.toBe(made.span);
});

test.each([
  undefined,
  7,
  "",
  `01-${trace}-${span}-01`,
  `00-${trace.toUpperCase()}-${span}-01`,
  `00-${"0".repeat(32)}-${span}-01`,
  `00-${trace}-${"0".repeat(16)}-01`,
  `00-${trace}-${span}-01-more`,
])("%s is no trace", (value) => expect(readTrace(value)).toBeUndefined());

test("a request with a trace that is none is still a request", () => {
  const text = JSON.stringify({ type: "request", id: 1, method: "ping", trace: { a: 1 } });
  expect(parseMessage(new TextEncoder().encode(text))).toMatchObject({
    kind: "message",
    message: { method: "ping" },
  });
});

test("a call carries its trace, and only when it has one", async () => {
  const written: string[] = [];
  const client = new ClientConnection({
    app: { name: "test", version: "1" },
    write: (bytes) => written.push(new TextDecoder().decode(bytes)),
    close: () => {},
  });
  client.open();
  const calls = [
    client.call("ping", {}, { trace: formatTrace({ trace, span }) }),
    client.call("ping"),
  ];
  client.close();
  await Promise.allSettled(calls);
  expect(written.filter((text) => text.includes('"ping"'))).toEqual([
    expect.stringContaining(`"trace":"00-${trace}-${span}-01"`),
    expect.not.stringContaining("trace"),
  ]);
});

function setup() {
  let clock = 1000;
  let ended = 0;
  const record = new AppRecord({ now: () => clock, steady: () => clock, ended: () => ended++ });
  return { record, pass: (ms: number) => (clock += ms), ended: () => ended };
}

async function taken(record: AppRecord): Promise<RecordEntry[]> {
  let given: RecordEntry[] = [];
  await record.handOver(async (params) => {
    recordMethods["record.add"].params.parse(params);
    given = params.entries;
    return true;
  });
  return given;
}

test("work is measured with its parts, and handed over once", async () => {
  const { record, pass, ended } = setup();
  const connect = record.start("app_connect");
  const reach = record.start("app_step", { of: connect, step: "reach" });
  pass(250);
  reach.end();
  expect(ended()).toBe(0);
  pass(750);
  connect.end({ error: "timeout" });
  connect.end();
  expect(ended()).toBe(1);
  expect(await taken(record)).toEqual([
    {
      ...reach.id,
      parent: connect.id.span,
      operation: "app_step",
      step: "reach",
      start: 1000,
      seconds: 0.25,
    },
    { ...connect.id, operation: "app_connect", start: 1000, seconds: 1, error: "timeout" },
  ]);
  expect(await taken(record)).toEqual([]);
});

test("what no server took is kept for the next time, the latest only", async () => {
  const { record } = setup();
  record.start("app_connect").end({ error: "timeout" });
  await record.handOver(async () => {
    record.start("app_send").end();
    return false;
  });
  expect((await taken(record)).map(({ operation }) => operation)).toEqual([
    "app_connect",
    "app_send",
  ]);
  for (let count = 0; count < maxKeptEntries; count++) record.start("app_connect").end();
  record.start("app_send").end();
  const last = await taken(record);
  expect(last).toHaveLength(maxKeptEntries);
  expect(last.at(-1)!.operation).toBe("app_send");
});

test("an entry of the protocol fits in a message", () => {
  const entry = { ...newTrace(), operation: "app_send", start: 1, seconds: 0 };
  const params = { now: 2, entries: Array.from({ length: 100 }, () => entry) };
  expect(
    encodeMessage({ type: "request", id: 1, method: "record.add", params }).length,
  ).toBeLessThan(64 * 1024);
});
