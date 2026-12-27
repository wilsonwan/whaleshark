import { expect, test } from "vite-plus/test";
import { parseExactly } from "./exact-json.ts";
import { LineReader, readRequest } from "./mcp-requests.ts";

const call = { do: "call", id: 1, session: 2, server: "s1", tool: "look_up", arguments: {} };
const read = (value: unknown) => readRequest(Buffer.from(JSON.stringify(value)));

test("the five requests are read", () => {
  for (const request of [
    call,
    { do: "app", id: 0, session: 0, server: "s1", uri: "ui://notes/view" },
    { ...call, arguments: { at: "__proto__", more: [1, { a: null }] } },
    { do: "tools", id: 0, session: 0, server: "s1" },
    { do: "cancel", id: 7 },
    { do: "end", session: 7 },
  ])
    expect(read(request)).toEqual(request);
});

test("anything else is not a request", () => {
  for (const other of [
    null,
    [],
    "tools",
    { do: "app", id: 0, session: 0, server: "s1", uri: "https://notes.example" },
    {},
    { ...call, do: "hub.take" },
    { ...call, do: ["call"] },
    { ...call, more: 1 },
    { ...call, computer: "someone-else" },
    { ...call, id: -1 },
    { ...call, id: 1.5 },
    { ...call, id: "1" },
    { ...call, id: 2 ** 40 },
    { ...call, tool: "a b" },
    { ...call, tool: "" },
    { ...call, server: "../s1" },
    { ...call, server: undefined },
    { ...call, arguments: [] },
    { ...call, arguments: null },
    { ...call, arguments: undefined },
    { ...call, command: "rm" },
    { do: "cancel", id: 1, server: "s1" },
    { do: "end" },
    { type: "hello", protocol: 1 },
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
  ])
    expect(read(other), JSON.stringify(other)).toBeUndefined();
  for (const bytes of [
    Buffer.alloc(0),
    Buffer.from("{"),
    Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x7d]),
    Buffer.from(`\ufeff${JSON.stringify({ do: "end", session: 1 })}`),
    Buffer.from(`${JSON.stringify(call)}${JSON.stringify(call)}`),
    Buffer.from("[".repeat(200_000)),
    Buffer.from("WHALESHARK/1"),
  ])
    expect(readRequest(bytes)).toBeUndefined();
});

test("a number in the arguments goes on as it was written", () => {
  const text = '{"id":12345678901234567890,"n":1.0,"e":1e400,"s":3,"__proto__":{"a":1}}';
  expect(JSON.stringify(parseExactly(text))).toBe(text);
  const request = `{"do":"call","id":1,"session":2,"server":"s1","tool":"t","arguments":${text}}`;
  expect(JSON.stringify(readRequest(Buffer.from(request)))).toBe(request);
});

test("lines come whole from any pieces, and one over the limit ends the reading", () => {
  const text = "one\ntwo\n\nthree\n";
  for (let cut = 0; cut <= text.length; cut++) {
    const reader = new LineReader(5);
    const lines = [text.slice(0, cut), text.slice(cut)].flatMap((part) =>
      reader.push(Buffer.from(part))!,
    );
    expect(lines.map(String)).toEqual(["one", "two", "", "three"]);
  }
  const reader = new LineReader(5);
  expect(reader.push(Buffer.from("12345"))).toEqual([]);
  expect(reader.push(Buffer.from("6"))).toBeUndefined();
  expect(new LineReader(5).push(Buffer.from("ok\n123456\n"))).toBeUndefined();
});
