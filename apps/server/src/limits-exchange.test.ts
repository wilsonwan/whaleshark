import { PassThrough } from "node:stream";
import { expect, test } from "vite-plus/test";
import { copilotLimits, copilotSignedIn } from "./copilot-usage.ts";
import { limitsExchange, type LimitsExchange } from "./limits-exchange.ts";

function frame(message: object) {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  return Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
}
const ready = { ok: true, protocolVersion: 4, version: "1.0.125" };
const connect = frame({ id: 1, result: ready });
const notice = frame({ method: "account.authChanged", params: { login: "private-🐳" } });
const quota = frame({ id: 2, result: { quotaSnapshots: {} } });
async function setup() {
  let exchange!: LimitsExchange;
  await copilotLimits(async (args, steps) => {
    expect(args).toEqual(["--headless", "--stdio"]);
    exchange = steps!;
    return "{}";
  }, new AbortController().signal);
  const input = new PassThrough();
  const conversation = limitsExchange(exchange, input, 262144);
  return { input, conversation, exchange };
}

test("waits for each reply and discards a fragmented private notification", async () => {
  const { input, conversation } = await setup();
  const send = (bytes: Buffer) => {
    for (const byte of bytes) conversation.receive(Buffer.of(byte));
  };
  expect(String(input.read())).toContain('"method":"connect"');
  send(connect.subarray(0, -1));
  expect(input.read()).toBeNull();
  send(connect.subarray(-1));
  expect(String(input.read())).toContain('"method":"account.getQuota"');
  send(notice);
  expect(input.read()).toBeNull();
  expect(input.writableEnded).toBe(false);
  send(quota);
  expect(input.writableEnded).toBe(true);
  expect(conversation.finish()).toBe('{"jsonrpc":"2.0","id":2,"result":{"quotaSnapshots":{}}}');
  expect(() => send(quota)).toThrow();
});

test("rejects invalid UTF-8 inside an otherwise valid JSON string", async () => {
  const { conversation } = await setup();
  conversation.receive(connect);
  const reply = frame({ id: 2, result: { text: "!" } });
  reply[reply.indexOf("!")] = 255;
  expect(() => conversation.receive(reply)).toThrow();
});

test("rejects account notifications before the connect reply", async () => {
  const { conversation, input } = await setup();
  input.read();
  expect(() => conversation.receive(notice)).toThrow();
  expect(input.read()).toBeNull();
});

test("a sign-in status may have account notifications before the first reply and after the last", async () => {
  let exchange!: LimitsExchange;
  await copilotSignedIn(async (_, steps) => {
    exchange = steps!;
    return "{}";
  }, {});
  const input = new PassThrough();
  const conversation = limitsExchange(exchange, input, 262144);
  input.read();
  const status = frame({ id: 2, result: { isAuthenticated: false } });
  conversation.receive(Buffer.concat([notice, connect]));
  expect(String(input.read())).toContain('"method":"auth.getStatus"');
  conversation.receive(Buffer.concat([status, notice]));
  conversation.receive(notice);
  expect(input.writableEnded).toBe(true);
  expect(conversation.finish()).toBe('{"jsonrpc":"2.0","id":2,"result":{"isAuthenticated":false}}');
});

test("rejects invalid startup replies without writing the query", async () => {
  for (const result of [
    null,
    { ...ready, ok: false },
    { ...ready, protocolVersion: 3 },
    { ...ready, version: 1 },
    { ...ready, version: "bad" },
    { ...ready, version: "1.0.124" },
    { ...ready, version: "x1.0.125" },
  ]) {
    const { input, conversation } = await setup();
    input.read();
    expect(() => conversation.receive(frame({ id: 1, result }))).toThrow();
    expect(input.read()).toBeNull();
  }
});

test("rejects requests, wrong ids, duplicates, errors, bad framing and incomplete replies", async () => {
  for (const message of [
    connect,
    frame({ id: 3, result: {} }),
    frame({ id: 2 }),
    frame({ id: 2, error: {}, result: {} }),
    frame({ id: 2, method: "account.authChanged" }),
    frame({ method: "other" }),
    frame({ method: "account.authChanged", result: {} }),
    frame({ jsonrpc: "1.0", id: 2, result: {} }),
    Buffer.concat([quota, quota]),
    Buffer.from("content-length: 2\r\n\r\n{}"),
    Buffer.from("Content-Length: 262144\r\n\r\n"),
    Buffer.from("x".repeat(26)),
    Buffer.from("Content-Length: 1\r\n\r\n{"),
    Buffer.concat([Buffer.from("Content-Length: 1\r\n\r\n"), Buffer.of(255)]),
  ]) {
    const { conversation } = await setup();
    conversation.receive(connect);
    expect(() => conversation.receive(message)).toThrow();
  }
  const { conversation } = await setup();
  expect(() => conversation.receive(Buffer.concat([connect, quota]))).toThrow();
  const partial = (await setup()).conversation;
  partial.receive(connect);
  partial.receive(quota.subarray(0, -1));
  expect(() => partial.finish()).toThrow();
});

test("both outgoing UTF-8 frames together fit exactly 4096 bytes", async () => {
  const { exchange } = await setup();
  const run = (extra: number) => {
    const input = new PassThrough();
    const play = limitsExchange(
      {
        ...exchange,
        query: { ...exchange.query, params: { text: "🐳".repeat(900) + "x".repeat(extra) } },
      },
      input,
      262144,
    );
    play.receive(connect);
    return input.readableLength;
  };
  const remaining = 4096 - run(0);
  expect(run(remaining)).toBe(4096);
  expect(() => run(remaining + 1)).toThrow();
});
