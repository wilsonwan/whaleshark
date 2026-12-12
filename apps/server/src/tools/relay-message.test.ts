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
