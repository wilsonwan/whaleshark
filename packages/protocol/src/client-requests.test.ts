import { afterEach, expect, test, vi } from "vite-plus/test";
import { ClientConnection, maxUploadUnsentBytes, type ClientOptions } from "./client.ts";
import {
  BrowserReadError,
  clientMethods,
  checkedBrowserResult,
  type BrowserReadResult,
} from "./client-methods.ts";
import { clientMethodExamples, eventExamples } from "./examples.ts";
import { encodeDataFrame, preamble } from "./frame.ts";
import { encodeMessage, type Message } from "./messages.ts";
import { MessageReader } from "./reader.ts";
import { concat } from "./test-random.ts";

function deferredPage() {
  let resolve!: (value: BrowserReadResult) => void;
  const promise = new Promise<BrowserReadResult>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}
const params = { session: "s", generation: "a".repeat(32), part: "text" as const, from: 0 };
const page = {
  part: "text" as const,
  url: "http://127.0.0.1/",
  title: "Page",
  text: "ok",
  next: null,
  truncated: false,
};
const request = (id: number, session = "s"): Message => ({
  type: "request",
  id,
  method: "browser.read",
  params: { ...params, session },
});
const cancel = (id: number): Message => ({ type: "event", name: "browser.cancel", data: { id } });
function setup(
  options: Partial<ClientOptions> = {},
  serverFirst = false,
  features = ["clientRequests", "portForwardStreams"],
) {
  const messages: Message[] = [];
  const reader = new MessageReader();
  const onEvent = vi.fn();
  const onData = vi.fn();
  const client = new ClientConnection({
    app: { name: "desktop", version: "1" },
    close: vi.fn(),
    unsentBytes: () => 0,
    onEvent,
    onData,
    write(bytes) {
      reader.push(bytes);
      for (let item = reader.next(); item; item = reader.next()) {
        if (item.kind !== "message") throw Error(item.kind);
        messages.push(item.message);
        if (item.message.type === "hello") reader.helloAccepted();
      }
    },
    ...options,
  });
  if (!serverFirst) client.open();
  client.receive(
    concat(
      preamble,
      encodeMessage({ type: "hello", protocol: 1, features, app: client.hello.app }),
    ),
  );
  if (serverFirst) client.open();
  const send = (...items: Message[]) =>
    client.receive(concat(...items.map((m) => encodeMessage(m))));
  return { messages, client, send, onEvent, onData };
}
afterEach(() => {
  vi.useRealTimers();
});

test("client methods have their own examples and project bounded results", () => {
  for (const [name, spec] of Object.entries(clientMethods)) {
    const examples = clientMethodExamples[name as keyof typeof clientMethods];
    for (const input of examples.params) expect(spec.params.parse(input)).toEqual(input);
    for (const output of examples.result) expect(spec.result.parse(output)).toEqual(output);
  }
  expect(checkedBrowserResult(page, 1048576)).toBeUndefined();
  const spec = clientMethods["browser.read"];
  const limit = { ...params, session: "😺".repeat(200), from: 1048576 };
  expect(spec.params.parse(limit)).toEqual(limit);
  for (const patch of [
    { session: limit.session + "s" },
    { from: 1048577 },
    { from: -1 },
    { from: 0.5 },
    { part: "html" },
    { generation: "A".repeat(32) },
    { generation: "0".repeat(31) },
  ])
    expect(spec.params.safeParse({ ...params, ...patch }).success).toBe(false);
  expect(
    checkedBrowserResult({ ...page, text: "x".repeat(6000), title: "😀".repeat(120), extra: 1 }, 0)
      ?.text,
  ).toHaveLength(6000);
  for (const patch of [
    { next: 3 },
    { next: 1 },
    { url: page.url + "?private" },
    { url: page.url + "#private" },
    { url: "http://user@127.0.0.1/" },
    { url: "file:///private" },
    { next: 0 },
    { text: "x".repeat(6001) },
    { text: "😀".repeat(2048) },
    { title: "a".repeat(121) },
    { url: "x".repeat(2049) },
    { text: "\u202e" },
  ])
    expect(checkedBrowserResult({ ...page, ...patch }, 0)).toBeUndefined();
});

test.each([true, false])("both directions can use the same id, server first %s", async (first) => {
  const done = deferredPage();
  const { client, messages, send, onData, onEvent } = setup(
    { browserRead: () => done.promise, portForwardStreams: { schedule: queueMicrotask } },
    first,
  );
  expect(client.features).toEqual(["portForwardStreams", "clientRequests"]);
  const ping = client.call("ping");
  send(request(1), { type: "reply", id: 1, result: {} }, cancel(99), {
    type: "event",
    name: "terminals.removed",
    data: eventExamples["terminals.removed"][0] as Record<string, unknown>,
  });
  client.receive(encodeDataFrame(10, Uint8Array.of(1)));
  await expect(ping).resolves.toEqual({});
  expect(onData).toHaveBeenCalledOnce();
  expect(onEvent).toHaveBeenCalledOnce();
  done.resolve(page);
  await vi.waitFor(() => expect(messages.at(-1)).toEqual({ type: "reply", id: 1, result: page }));
  client.close();
});

test("no opt-in or no agreement ignores requests and cancellations", () => {
  for (const peer of [setup(), setup({ browserRead: async () => page }, false, [])]) {
    peer.send(request(0), cancel(0));
    expect(peer.client.features).toEqual([]);
    expect(peer.messages).toHaveLength(1);
    expect(peer.onEvent).not.toHaveBeenCalled();
  }
});

test("the high water mark includes refusals and a stalled writer closes only its connection", () => {
  let held = 0;
  const { client, messages, send } = setup({
    browserRead: async () => page,
    unsentBytes: () => held,
  });
  send(
    { ...request(2), method: "private" } as Message,
    request(2),
    request(1),
    { type: "request", id: 3, method: "browser.read", params: { generation: "private" } },
    request(4, "x".repeat(16384)),
  );
  expect(messages.slice(1)).toMatchObject([
    { error: { code: "unknown_method" } },
    { error: { code: "invalid_params" } },
    { error: { code: "invalid_params" } },
  ]);
  expect(JSON.stringify(messages)).not.toContain("private");
  held = maxUploadUnsentBytes;
  send({ type: "request", id: Number.MAX_SAFE_INTEGER, method: "unknown" });
  expect(client.end?.kind).toBe("closed");
});

test("four panes run once, cancelled and expired work cannot reply late", async () => {
  vi.useFakeTimers();
  const signals: AbortSignal[] = [];
  const done = deferredPage();
  const { client, messages, send } = setup({
    browserRead: (_, signal) => {
      signals.push(signal);
      return done.promise;
    },
  });
  send(request(0), request(1), request(2, "b"), request(3, "c"), request(4, "d"), request(5, "e"));
  await Promise.resolve();
  expect(signals).toHaveLength(4);
  expect(messages.slice(1)).toMatchObject([
    { id: 1, error: { code: "limit_reached" } },
    { id: 5, error: { code: "limit_reached" } },
  ]);
  send(cancel(0), cancel(0));
  expect(signals[0]?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(14999);
  expect(messages).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(signals.every((s) => s.aborted)).toBe(true);
  expect(messages.slice(3)).toMatchObject(
    [2, 3, 4].map((id) => ({ id, error: { code: "timed_out" } })),
  );
  send(request(6));
  await Promise.resolve();
  client.streamClosed();
  expect(signals[4]?.aborted).toBe(true);
  done.resolve(page);
  await vi.runAllTimersAsync();
  expect(messages).toHaveLength(6);
  expect(vi.getTimerCount()).toBe(0);
});

test("only known failures and checked results leave the handler", async () => {
  vi.useFakeTimers();
  const { send, messages } = setup({
    async browserRead({ session }) {
      if (session === "a") throw new BrowserReadError("browser_not_shared");
      if (session === "b") throw Error("private");
      return { ...page, text: "private".repeat(1000) };
    },
  });
  send(request(0, "a"), request(1, "b"), request(2, "c"));
  await vi.advanceTimersByTimeAsync(0);
  expect(messages.slice(1)).toMatchObject(
    ["browser_not_shared", "browser_unavailable", "browser_unavailable"].map((code) => ({
      error: { code },
    })),
  );
  expect(JSON.stringify(messages)).not.toContain("private");
});

test("the envelope limit includes framing and unknown fields", async () => {
  vi.useFakeTimers();
  const read = vi.fn(async () => page);
  const { messages, send } = setup({ browserRead: read });
  const padded = (id: number, size: number): Message => {
    const input = { ...params, future: "" };
    const frame = { type: "request" as const, id, method: "browser.read", params: input };
    input.future = "x".repeat(size - encodeMessage(frame).length);
    return frame;
  };
  send(padded(0, 16384), padded(1, 16385));
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledOnce();
  expect(messages.slice(1)).toMatchObject([
    { id: 1, error: { code: "invalid_params" } },
    { id: 0, result: page },
  ]);
  const extra = { ...page, future: "" };
  extra.future = "x".repeat(8192 - JSON.stringify(extra).length);
  expect(checkedBrowserResult(extra, 0)).toEqual(page);
  expect(checkedBrowserResult({ ...extra, future: extra.future + "x" }, 0)).toBeUndefined();
});

test("an upload continues across an independent cancellation and failed reverse writes close the connection", async () => {
  vi.useFakeTimers();
  const read = vi.fn(async () => page);
  const { client, send } = setup({ browserRead: read });
  const upload = client.upload({ name: "n.bin", bytes: Uint8Array.of(1) });
  const attachment = { id: "a1", kind: "file", name: "n.bin", size: 1, mediaType: null };
  send(request(1), cancel(1), { type: "reply", id: 1, result: { attachment } });
  await expect(upload).resolves.toEqual({ attachment });
  expect(read).not.toHaveBeenCalled();
  let fail = false;
  const broken = setup({
    browserRead: read,
    write: () => {
      if (fail) throw Error("socket");
    },
  });
  fail = true;
  broken.send(request(0));
  await vi.advanceTimersByTimeAsync(0);
  expect(broken.client.end).toEqual({ kind: "closed" });
  expect(vi.getTimerCount()).toBe(0);
});

test("announcement errors do not pass peer messages to callers", async () => {
  const { client, send } = setup({ browserRead: async () => page });
  const announce = () => client.call("browser.announce", { ...params, shared: true });
  const first = announce();
  send({ type: "reply", id: 1, error: { code: "conflict", message: "private" } });
  await expect(first).rejects.toMatchObject({
    failure: { code: "conflict", message: expect.not.stringContaining("private") },
  });
  const next = announce();
  send({ type: "reply", id: 2, result: { extra: "x".repeat(16384) } });
  await expect(next).rejects.toMatchObject({ failure: { code: "browser_unavailable" } });
});

test("a carrier without an unsent byte count never advertises or answers client requests", () => {
  const { client, send, messages } = setup({
    browserRead: async () => page,
    unsentBytes: undefined,
  });
  send({ type: "request", id: 0, method: "unknown" });
  expect(client.hello.features).not.toContain("clientRequests");
  expect(messages).toHaveLength(1);
});

test("a cancelled read finishing on an open connection sends no reply", async () => {
  vi.useFakeTimers();
  const done = deferredPage();
  const read = vi.fn(() => done.promise);
  const { send, client, messages } = setup({ browserRead: read });
  send(request(0));
  await Promise.resolve();
  expect(read).toHaveBeenCalledOnce();
  send(cancel(0));
  done.resolve(page);
  await vi.advanceTimersByTimeAsync(0);
  expect(client.end).toBeUndefined();
  expect(messages).toHaveLength(1);
  client.close();
});
