import { GivenSecrets } from "../given-secrets.ts";
import { RelayLink } from "./relay-link.ts";
import { TestClock } from "../test-sessions.ts";
import { Writable } from "node:stream";
import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vite-plus/test";
import { decodeMessage, validResult } from "./relay-message.ts";
import {
  LinkBuffers,
  RelayBudget,
  RelayWriter,
  maxPayload,
  maxPending,
  maxMessages,
} from "./relay-buffers.ts";

const base = { jsonrpc: "2.0", id: 1 };
const ping = { ...base, method: "ping" };
const decode = (value: unknown) => decodeMessage(Buffer.from(JSON.stringify(value)));
test("only a single unambiguous envelope is accepted", () => {
  for (const bad of [
    [ping],
    { ...ping, id: null },
    { ...ping, id: 0.5 },
    { ...ping, id: 2 ** 53 },
    { ...ping, params: [] },
    { ...ping, result: {} },
    { ...ping, method: "notifications/initialized" },
    { ...ping, method: "tools/call", params: { name: "bad tool" } },
    { ...base, result: {}, error: { code: 1, message: "oops" } },
    { ...base, error: { code: 1.5, message: "oops" } },
    { ...base, error: { code: 1 } },
    { ...base, result: null },
    { ...base, method: 2 },
    { ...base, method: "initialize" },
    { jsonrpc: "2.0", method: "notifications/cancelled", params: {} },
    { ...ping, jsonrpc: "1.0" },
  ])
    expect(decode(bad)).toBeUndefined();
  expect(
    decodeMessage(Buffer.from('{"jsonrpc":"2.0","id":1,"\\u0069d":2,"method":"ping"}')),
  ).toBeUndefined();
  expect(
    decodeMessage(
      Buffer.concat([
        Buffer.from('{"jsonrpc":"2.0","method":"'),
        Buffer.from([255]),
        Buffer.from('"}'),
      ]),
    ),
  ).toBeUndefined();
  const original =
    '{ "jsonrpc":"2.0", "id":"1", "method":"custom", "x":{"n":9007199254740993, "value":"x  y"} }';
  expect(decodeMessage(Buffer.from(original))?.compact).toBe(
    '{"jsonrpc":"2.0","id":"1","method":"custom","x":{"n":9007199254740993,"value":"x  y"}}',
  );
});

test("credential checks see decoded keys and nested values", () => {
  const credential = randomUUID();
  const escaped = Array.from(
    credential,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  ).join("");
  for (const field of [
    '"' + escaped + '":true',
    '"nested":[{"description":"a' + escaped + 'z"}]',
  ]) {
    const bytes = Buffer.from('{"jsonrpc":"2.0","id":1,"result":{' + field + "}}");
    expect(!!decodeMessage(bytes)).toBe(true);
    expect(!!decodeMessage(bytes, (text) => text.includes(credential))).toBe(false);
  }
});

test("validate tool schemas, case-sensitive names, and the initialization result", () => {
  const tool = {
    name: "a".repeat(128),
    inputSchema: { type: "object" },
    description: "<b>text</b>",
  };
  const list = (...tools: unknown[]) => validResult("tools/list", { tools });
  expect(list(tool, { ...tool, name: tool.name.toUpperCase() })).toBe(true);
  expect(list(tool, tool)).toBe(false);
  for (const name of ["", "a".repeat(129), "bad name", "a/b", "🐋"])
    expect(list({ ...tool, name })).toBe(false);
  for (const inputSchema of [{}, null, { type: "number" }, { type: "object", required: 2 }])
    expect(list({ ...tool, inputSchema })).toBe(false);
  expect(validResult("initialize", { capabilities: {}, protocolVersion: "2025-11-25" })).toBe(
    false,
  );
  expect(validResult("initialize", undefined)).toBe(true);
});

test("fragmented stdout counts bytes before decoding, even without LF", () => {
  const overflow = vi.fn();
  const lines = new LinkBuffers(new RelayBudget(), overflow);
  const data = Buffer.from("🐋");
  const complete = vi.fn((line: Buffer) => line.length);
  lines.read(Buffer.alloc(maxPayload - data.length), complete);
  for (const byte of data) lines.read(Buffer.from([byte]), complete);
  lines.read(Buffer.from("\n"), complete);
  expect(complete.mock.results[0]?.value).toBe(4194304);
  lines.read(Buffer.alloc(maxPayload - 1), complete);
  lines.read(data.subarray(0, 1), complete);
  expect(overflow).not.toHaveBeenCalled();
  lines.read(data.subarray(1), complete);
  expect(overflow).toHaveBeenCalledOnce();
  expect(complete).toHaveBeenCalledOnce();
  lines.close();
});

test("sixteen full links share 64 MiB, and closing any one releases its bytes exactly once", () => {
  const overflow = vi.fn();
  const budget = new RelayBudget();
  const buffers = Array.from({ length: 17 }, () => new LinkBuffers(budget, overflow));
  const releases = buffers.slice(0, 16).map((buffer) => buffer.hold(4 * 1024 * 1024));
  expect(overflow).not.toHaveBeenCalled();
  expect(buffers[16]!.hold(1)).toBeUndefined();
  expect(overflow).toHaveBeenCalledOnce();
  buffers[1]!.close();
  releases[1]!();
  expect(buffers[16]!.hold(maxPayload)).toBeDefined();
  expect(budget.take(1)).toBe(false);
  for (const buffer of buffers) buffer.close();
  expect(budget.take(maxPending)).toBe(true);
});

test("a stalled writer holds at most 64 messages including the current write", () => {
  const budget = new RelayBudget();
  const overflow = vi.fn();
  const buffers = new LinkBuffers(budget, overflow);
  const write = vi.fn();
  const writer = new RelayWriter(new Writable({ write }));
  for (let n = 0; n < maxMessages; n++) writer.send({ text: "a", release: buffers.hold(1)! });
  expect(write).toHaveBeenCalledOnce();
  expect(overflow).not.toHaveBeenCalled();
  expect(buffers.hold(1)).toBeUndefined();
  expect(overflow).toHaveBeenCalledOnce();
  writer.clear();
  writer.stream.destroy();
  expect(budget.take(maxPending)).toBe(true);
});

test.each(["true", "false", "null", "123456789123456789", "2.51e-7"])(
  "the literal %s is checked before delivery",
  (literal) => {
    const line = Buffer.from('{"jsonrpc":"2.0","id":1,"result":{"value":' + literal + "}}");
    expect(!!decodeMessage(line)).toBe(true);
    expect(!!decodeMessage(line, (text) => text === literal)).toBe(false);
  },
);

test.each(["1.00000000000000001", "1e-500", "12.00000000000000001e1"])(
  "rounded ids cannot match in either direction (%s)",
  (id) => {
    for (const fields of ['"result":{}', '"method":"ping"']) {
      expect(
        decodeMessage(Buffer.from('{"jsonrpc":"2.0","id":' + id + "," + fields + "}")),
      ).toBeUndefined();
    }
  },
);
test("integral decimal ids match by value and extension numbers remain opaque", () => {
  for (const id of ["1.0000", "10e-1", "0.001e3"]) {
    expect(
      decodeMessage(
        Buffer.from('{"jsonrpc":"2.0","id":' + id + ',"result":{"id":1.00000000000000001}}'),
      )?.message,
    ).toMatchObject({ id: 1 });
  }
});

test("progress requires a token and numeric progress", () => {
  const notification = { jsonrpc: "2.0", method: "notifications/progress" };
  const params = { progressToken: 1, progress: 0 };
  expect(decode({ ...notification, params })).toBeDefined();
  for (const invalid of [
    { progressToken: [] },
    { progress: "zero" },
    { total: false },
    { message: 3 },
  ]) {
    expect(decode({ ...notification, params: { ...params, ...invalid } })).toBeUndefined();
  }
});

test.each([true, false])(
  "a fragmented stdout line takes one message slot, read first %s",
  (first) => {
    const overflow = vi.fn();
    const buffers = new LinkBuffers(new RelayBudget(), overflow);
    const read = () => buffers.read(Buffer.from("a"), vi.fn());
    for (let n = 0; n < 63; n++) buffers.hold(1);
    if (first) {
      read();
      read();
    } else buffers.hold(1);
    expect(overflow).not.toHaveBeenCalled();
    if (first) buffers.hold(1);
    else read();
    expect(overflow).toHaveBeenCalledOnce();
    buffers.close();
  },
);

test("the command gets a ping reply during startup, through exactly 65536 distinct ids", async () => {
  const failures: string[] = [];
  const clock = new TestClock();
  const link = new RelayLink({
    clock,
    budget: new RelayBudget(),
    name: "notes",
    secrets: new GivenSecrets(),
    ended: () => {},
    refused: (reason) => failures.push(reason),
  });
  let count = 0;
  let matched = true;
  const pipe = new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (chunk.toString() !== JSON.stringify({ jsonrpc: "2.0", id: count, result: {} }) + "\n")
        matched = false;
      count++;
      done();
    },
  });
  try {
    link.attach(pipe, []);
    const ping = (id: number) =>
      link.read(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method: "ping" }) + "\n"));
    ping(0);
    expect(count).toBe(1);
    for (let id = 1; id < 65536; id++) {
      ping(id);
      if (id % 32 === 31) await new Promise((resolve) => setImmediate(resolve));
    }
    expect(count).toBe(65536);
    expect(matched).toBe(true);
    expect(link.closed).toBe(false);
    ping(65536);
    expect(link.closed).toBe(true);
    expect(failures).toEqual(["65536 request ids per direction"]);
    expect(count).toBe(65536);
  } finally {
    link.close();
    pipe.destroy();
  }
}, 20000);

test("progress and cancellation references also use exact integers", () => {
  for (const fields of [
    '"method":"notifications/cancelled","params":{"requestId":1.00000000000000001}',
    '"method":"notifications/progress","params":{"progressToken":1.00000000000000001,"progress":1}',
    '"id":2,"method":"ping","params":{"_meta":{"progressToken":1.00000000000000001}}',
  ]) {
    expect(decodeMessage(Buffer.from('{"jsonrpc":"2.0",' + fields + "}"))).toBeUndefined();
  }
});

test("the end of a GET waits for every queued event, even when the first write blocks", async () => {
  const delivered: string[] = [];
  let resume!: () => void;
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      delivered.push(chunk.toString());
      if (delivered.length === 1) resume = done;
      else done();
    },
  });
  const writer = new RelayWriter(stream);
  const finished = new Promise<void>((done) => stream.once("finish", done));
  const release = vi.fn();
  for (const text of ["one", "two", "three"]) writer.send({ text, release });
  writer.end();
  expect(delivered).toEqual(["one"]);
  expect(release).not.toHaveBeenCalled();
  resume();
  await finished;
  expect(delivered.filter(Boolean)).toEqual(["one", "two", "three"]);
  expect(release).toHaveBeenCalledTimes(3);
});
