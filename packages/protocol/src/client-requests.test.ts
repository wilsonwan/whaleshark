import { afterEach, expect, test, vi } from "vite-plus/test";
import { ClientConnection, maxUploadUnsentBytes, type ClientOptions } from "./client.ts";
import {
  BrowserReadError,
  clientMethods,
  checkedBrowserOpenResult,
  checkedBrowserResult,
  type BrowserReadResult,
} from "./client-methods.ts";
import { clientMethodExamples, eventExamples } from "./examples.ts";
import { encodeDataFrame, preamble } from "./frame.ts";
import { encodeMessage, type Message } from "./messages.ts";
import { MessageReader } from "./reader.ts";
import { concat } from "./test-random.ts";
import { supportedFeatures } from "./version.ts";
import {
  maxPictureBytes,
  maxVisualReplyBytes,
  visualCheckDeadlineMs,
  type VisualCheckResult,
} from "./visual-check.ts";

function deferredPage<T = BrowserReadResult>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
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
  const full = checkedBrowserResult(
    { ...page, text: "x".repeat(6000), title: "😀".repeat(120), extra: 1 },
    0,
  );
  expect(full?.part === "text" && full.text).toHaveLength(6000);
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

const document = "d".repeat(32);
const ref = "e".repeat(32);
const actionParams = {
  session: params.session,
  generation: params.generation,
  input: { document, action: "click", ref },
};
const actionRequest: Message = {
  type: "request",
  id: 0,
  method: "browser.act",
  params: actionParams,
};
const outlineRequest: Message = {
  type: "request",
  id: 1,
  method: "browser.read",
  params: { ...params, part: "outline" },
};
const actionResult = { url: page.url, title: page.title, changed: false };
const outline = {
  part: "outline" as const,
  document,
  url: page.url,
  title: page.title,
  items: [{ role: "button" as const, name: "Go", ref }],
  next: 1,
  truncated: true,
};

test("only peers with both features and both handlers can request control", async () => {
  for (const features of [
    [],
    ["clientRequests"],
    ["browserActions"],
    ["clientRequests", "browserActions"],
  ]) {
    const browserRead = vi.fn(async () => outline);
    const browserAct = vi.fn(async () => actionResult);
    const { client, send, messages } = setup({ browserRead, browserAct }, false, features);
    send(actionRequest, outlineRequest);
    if (features.length === 2) {
      await vi.waitFor(() =>
        expect(messages.at(-1)).toMatchObject({ id: 0, result: actionResult }),
      );
      expect(messages[1]).toMatchObject({ id: 1, error: { code: "limit_reached" } });
      send({ ...outlineRequest, id: 2 });
      await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ id: 2, result: outline }));
    } else {
      expect(messages).toHaveLength(features.includes("clientRequests") ? 3 : 1);
      expect(browserAct).not.toHaveBeenCalled();
      expect(browserRead).not.toHaveBeenCalled();
    }
    client.close();
  }
  for (const options of [
    { browserAct: async () => actionResult },
    { browserRead: async () => page },
    { browserRead: async () => page, browserAct: async () => actionResult, unsentBytes: undefined },
  ]) {
    const { client } = setup(options);
    expect(client.hello.features).not.toContain("browserActions");
    client.close();
  }
});

test("each action requires exactly its own fields and bounded Unicode strings", () => {
  const valid = (input: unknown) =>
    clientMethods["browser.act"].params.safeParse({ ...actionParams, input }).success;
  const url = page.url + "a".repeat(2048 - page.url.length);
  for (const action of [
    { action: "type", ref, text: "😀".repeat(2000) },
    { action: "select", ref, text: "😀".repeat(200) },
    { action: "navigate", url },
    { action: "click", ref },
    { action: "scroll", direction: "down" },
    { action: "scroll", direction: "up" },
    ...["back", "forward", "reload"].map((action) => ({ action })),
    ...[
      "Enter",
      "Tab",
      "Backspace",
      "Delete",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
      "PageUp",
      "PageDown",
    ].map((key) => ({ action: "press", key })),
  ]) {
    const input = { document, ...action };
    expect(valid(input)).toBe(true);
    expect(valid(action)).toBe(false);
    expect(valid({ ...input, approved: true })).toBe(false);
    expect(valid({ ...input, document: document.toUpperCase() })).toBe(false);
    for (const field of ["text", "ref", "url", "direction", "key"]) {
      if (field in action) expect(valid({ ...input, [field]: undefined })).toBe(false);
      else expect(valid({ ...input, [field]: ref })).toBe(false);
    }
  }
  for (const invalid of [
    { action: "type", ref, text: "a".repeat(2001) },
    { action: "select", ref, text: "a".repeat(201) },
    { action: "type", ref, text: "" },
    { action: "type", ref, text: "\ud800" },
    { action: "scroll", direction: "left" },
    { action: "press", key: "Escape" },
    { action: "click", ref: "short" },
    ...[url + "x", "/", "file:///tmp", "https://a:b@example.test/"].map((url) => ({
      action: "navigate",
      url,
    })),
  ])
    expect(valid({ ...invalid, document })).toBe(false);
});

test("outline paging counts only complete items and bounds names, offsets and encoded bytes", () => {
  const valid = (from: number) =>
    clientMethods["browser.read"].params.safeParse({ ...params, part: "outline", from }).success;
  expect(valid(5000)).toBe(true);
  expect(valid(5001)).toBe(false);
  const item = outline.items[0]!;
  const items = Array.from({ length: 64 }, (_, i) => ({
    ...item,
    ref: i.toString(16).padStart(32, "0"),
  }));
  expect(checkedBrowserResult({ ...outline, items, next: 5000 }, 4936)?.part).toBe("outline");
  expect(
    checkedBrowserResult({ ...outline, items: [...items, item], next: null }, 0),
  ).toBeUndefined();
  expect(
    checkedBrowserResult(
      { ...outline, items: items.map((i) => ({ ...i, name: "😀".repeat(100) })), next: null },
      0,
    ),
  ).toBeUndefined();
  expect(
    checkedBrowserResult({ ...outline, items: [{ ...item, name: "😀".repeat(100) }] }, 0),
  ).toBeDefined();
  for (const patch of [
    { name: "a".repeat(101) },
    { name: "\u202e" },
    { level: 1 },
    { role: "input" },
    { ref: "x" },
  ])
    expect(checkedBrowserResult({ ...outline, items: [{ ...item, ...patch }] }, 0)).toBeUndefined();
  expect(checkedBrowserResult(outline, 1)).toBeUndefined();
  expect(checkedBrowserResult({ ...outline, next: null }, 5000)).toBeUndefined();
});

test("a malformed or oversized action never arrives and a late answer cannot be replayed", async () => {
  vi.useFakeTimers();
  const gate = deferredPage<typeof actionResult>();
  const browserAct = vi.fn((_input: unknown, _signal: AbortSignal) => gate.promise);
  const { send, client, messages } = setup({ browserRead: async () => page, browserAct }, false, [
    "clientRequests",
    "browserActions",
  ]);
  const input = { ...actionParams.input, action: "type", text: "\u0000".repeat(2000) };
  send(
    { ...actionRequest, params: { ...actionParams, input: { ...input, script: "private" } } },
    {
      ...actionRequest,
      id: 1,
      params: { ...actionParams, input },
      future: "x".repeat(5000),
    } as Message,
    { ...actionRequest, id: 2, params: { ...actionParams, input } },
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(messages.slice(1)).toMatchObject([
    { id: 0, error: { code: "invalid_params" } },
    { id: 1, error: { code: "invalid_params" } },
  ]);
  expect(browserAct).toHaveBeenCalledOnce();
  expect(browserAct.mock.calls[0]![0]).toEqual({ ...actionParams, input });
  send(cancel(2), { ...actionRequest, id: 2 });
  expect(browserAct.mock.calls[0]![1].aborted).toBe(true);
  gate.resolve(actionResult);
  await vi.advanceTimersByTimeAsync(15000);
  expect(messages).toHaveLength(3);
  expect(browserAct).toHaveBeenCalledOnce();
  expect(JSON.stringify(messages)).not.toContain("private");
  client.close();
});

const visual = clientMethodExamples["visual.check"];
const drawn = visual.result[1]! as VisualCheckResult;
const check = (id: number, params: object = visual.params[0]!): Message => ({
  type: "request",
  id,
  method: "visual.check",
  params: { ...params },
});

test("a check of a visual needs its own feature and nothing of the browser's", async () => {
  const visualCheck = vi.fn(async () => drawn);
  const { client, messages, send } = setup({ visualCheck }, false, ["visualChecks"]);
  expect(client.features).toEqual(["visualChecks"]);
  send(request(0), check(1, visual.params[1]));
  await vi.waitFor(() => expect(messages.at(-1)).toEqual({ type: "reply", id: 1, result: drawn }));
  expect(messages).toHaveLength(2);
  expect(visualCheck).toHaveBeenCalledExactlyOnceWith(visual.params[1], expect.any(AbortSignal));

  const browser = setup({ browserRead: async () => page, visualCheck }, false, ["clientRequests"]);
  browser.send(check(0));
  expect(browser.messages.at(-1)).toMatchObject({ error: { code: "unknown_method" } });
  expect(visualCheck).toHaveBeenCalledOnce();
});

test.each([
  ["an app that cannot draw", async () => Promise.reject(new Error("private"))],
  ["a result that does not fit", async () => ({ ...drawn, picture: "no JPEG" })],
])("%s is answered with a plain refusal", async (_name, visualCheck) => {
  const { messages, send } = setup({ visualCheck }, false, ["visualChecks"]);
  send(check(0), check(1, { ...visual.params[0], width: 5 }));
  await vi.waitFor(() => expect(messages).toHaveLength(3));
  expect(messages.slice(1)).toEqual([
    {
      type: "reply",
      id: 1,
      error: { code: "invalid_params", message: "Invalid parameters for a check of a visual." },
    },
    {
      type: "reply",
      id: 0,
      error: { code: "failed", message: "The app cannot draw a visual now." },
    },
  ]);
});

test("a picture that finds no room is left out without closing the connection", async () => {
  const close = vi.fn();
  const { messages, send } = setup(
    { visualCheck: async () => drawn, unsentBytes: () => maxUploadUnsentBytes - 100, close },
    false,
    ["visualChecks"],
  );
  send(check(0));
  await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ error: { code: "failed" } }));
  expect(close).not.toHaveBeenCalled();
});

test("checks have their own limit and deadline, and can be cancelled", async () => {
  vi.useFakeTimers();
  const signals: AbortSignal[] = [];
  const { messages, send } = setup(
    {
      browserRead: () => new Promise(() => {}),
      visualCheck: (_params, signal) => {
        signals.push(signal);
        return new Promise(() => {});
      },
    },
    false,
    ["clientRequests", "visualChecks"],
  );
  send(...[0, 1, 2, 3].map((id) => check(id)), ...[4, 5, 6, 7].map((id) => request(id, "s" + id)));
  await vi.advanceTimersByTimeAsync(0);
  expect(messages).toHaveLength(1);
  send(check(8));
  expect(messages.at(-1)).toMatchObject({ id: 8, error: { code: "limit_reached" } });
  send(cancel(0));
  expect(signals.map((signal) => signal.aborted)).toEqual([true, false, false, false]);
  await vi.advanceTimersByTimeAsync(visualCheckDeadlineMs - 1);
  expect(messages).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(messages.slice(2)).toEqual(
    [1, 2, 3].map((id) => ({
      type: "reply",
      id,
      error: { code: "timed_out", message: "The check of the visual timed out." },
    })),
  );
});

const filmRequest: Message = {
  type: "request",
  id: 0,
  method: "browser.film",
  params: { session: "s", generation: "a".repeat(32), transfer: 2 ** 31 },
};
const filmHandlers = {
  browserRead: async () => page,
  browserAct: async () => actionResult,
};

test("only a desktop that can open, read and act agrees to open an agent page", async () => {
  const features = ["clientRequests", "browserActions", "browserOpen"];
  const { session, generation } = params;
  const target = { session, generation };
  const input = { ...target, page: "8".repeat(32), url: "http://localhost:3000/start?test=1" };
  const open = { type: "request", method: "browser.open", params: input, id: 1 } as const;
  const release = { type: "event", name: "browser.release", data: target } as const;
  const result = { url: "http://127.0.0.1:3000/start", title: "Demo" };
  const browserOpen = {
    open: vi.fn(async () => ({ ...result, extra: "private" })),
    release: vi.fn(),
  };
  expect(supportedFeatures).toContain("browserOpen");
  for (const partial of [filmHandlers, { browserRead: filmHandlers.browserRead, browserOpen }]) {
    const older = setup(partial, false, features);
    expect(older.client.hello.features).not.toContain("browserOpen");
    older.send(open, release);
    expect(older.messages.at(-1)).toMatchObject({ error: { code: "unsupported" } });
  }
  const handlers = { ...filmHandlers, browserOpen };
  const olderServer = setup(handlers, false, features.slice(0, 2));
  olderServer.send(open, release);
  expect(olderServer.messages.at(-1)).toMatchObject({ error: { code: "unsupported" } });
  expect(browserOpen.open).not.toHaveBeenCalled();
  expect(browserOpen.release).not.toHaveBeenCalled();
  const both = setup(handlers, false, features);
  both.send(open);
  await vi.waitFor(() => expect(both.messages.at(-1)).toEqual({ type: "reply", id: 1, result }));
  expect(browserOpen.open).toHaveBeenCalledExactlyOnceWith(input, expect.any(AbortSignal));
  both.send({ ...release, data: { session } }, release);
  expect(browserOpen.release).toHaveBeenCalledExactlyOnceWith(target);
  expect(both.onEvent).not.toHaveBeenCalled();
});

test("opening accepts only absolute loopback addresses and returns bounded page metadata", () => {
  const spec = clientMethods["browser.open"];
  const { session, generation } = params;
  const target = { session, generation, page: "8".repeat(32), url: page.url };
  for (const url of [page.url, "https://[::1]:443/path", "http://localhost:3000/?test#here"])
    expect(spec.params.safeParse({ ...target, url }).success).toBe(true);
  for (const url of [
    "https://example.test/",
    "http://127.0.0.1.example.test",
    "http://127.1/",
    "http://localhost@127.0.0.1/",
    "http://127.0.0.1:0",
    "http://[::1]:65536/",
    "http://127.0.0.1:000080",
    "http://127.0.0.1\\@other",
    "file:///test",
    "localhost:3000",
    "//127.0.0.1/",
    "/page",
    page.url + " ".repeat(4),
    page.url + "x".repeat(2048),
  ])
    expect(spec.params.safeParse({ ...target, url }).success).toBe(false);
  expect(spec.params.safeParse({ ...target, document: generation }).success).toBe(false);
  for (const patch of [
    { url: page.url + "?private" },
    { url: page.url + "#private" },
    { url: "https://example.test/" },
    { title: "x".repeat(121) },
    { title: "\u202e" },
    { extra: "x".repeat(8192) },
  ])
    expect(spec.result.safeParse({ ...page, ...patch }).success).toBe(false);
});

test("the opened page can redirect within its origin and localhost can resolve to either loopback", () => {
  const requested = "http://localhost:5050/start?private";
  const ipv4 = { url: "http://127.0.0.1:5050/end", title: "Demo" };
  const ipv6 = { ...ipv4, url: "http://[::1]:5050/end" };
  for (const result of [ipv4, ipv6]) {
    expect(checkedBrowserOpenResult(result, requested)).toEqual(result);
    expect(checkedBrowserOpenResult(result, result.url)).toEqual(result);
    expect(checkedBrowserOpenResult(result, "http://localhost:4040/")).toBeUndefined();
    expect(checkedBrowserOpenResult(result, "https://localhost:5050/")).toBeUndefined();
    expect(checkedBrowserOpenResult(result, "https://example.test/")).toBeUndefined();
  }
  expect(checkedBrowserOpenResult(ipv4, ipv6.url)).toBeUndefined();
  expect(checkedBrowserOpenResult(ipv6, ipv4.url)).toBeUndefined();
});

test("a film needs its own feature on both sides", async () => {
  const all = ["clientRequests", "browserActions", "browserFilm"];
  const film = () => ({ begin: vi.fn(async () => {}), end: vi.fn() });
  const older = setup(filmHandlers, false, all);
  expect(older.client.hello.features).not.toContain("browserFilm");
  older.send(filmRequest);
  expect(older.messages.at(-1)).toMatchObject({ error: { code: "unsupported" } });
  const reader = setup({ browserRead: async () => page, browserFilm: film() }, false, all);
  expect(reader.client.hello.features).not.toContain("browserFilm");
  const unoffered = film();
  const { send, messages } = setup(
    { ...filmHandlers, browserFilm: unoffered },
    false,
    all.slice(0, 2),
  );
  send(filmRequest);
  expect(messages.at(-1)).toMatchObject({ error: { code: "unsupported" } });
  expect(unoffered.begin).not.toHaveBeenCalled();
  const offered = film();
  const both = setup({ ...filmHandlers, browserFilm: offered }, false, all);
  both.send(filmRequest);
  await vi.waitFor(() =>
    expect(both.messages.at(-1)).toEqual({ type: "reply", id: 0, result: {} }),
  );
  both.send({ type: "event", name: "browser.endFilm", data: { transfer: "x" } });
  both.send({ type: "event", name: "browser.endFilm", data: { transfer: 2 ** 31 } });
  expect(offered.end).toHaveBeenCalledExactlyOnceWith(2 ** 31);
  expect(both.onEvent).not.toHaveBeenCalled();
});

test("data waits for room, and is not sent once it is called off or the connection ended", async () => {
  let unsent = 11;
  const write = vi.fn();
  const { client } = setup({ unsentBytes: () => unsent, write });
  write.mockClear();
  const off = new AbortController();
  const data = new Uint8Array([1]);
  const send = (signal = new AbortController().signal) => client.sendDataAfter(10, 5, data, signal);
  const waiting = send();
  const cancelled = send(off.signal);
  off.abort();
  await cancelled;
  client.drained();
  await Promise.resolve();
  expect(write).not.toHaveBeenCalled();
  unsent = 10;
  client.drained();
  await waiting;
  expect(write).toHaveBeenCalledExactlyOnceWith(encodeDataFrame(5, data));
  unsent = 11;
  const late = send();
  client.close();
  write.mockClear();
  await late;
  expect(write).not.toHaveBeenCalled();
});

test("a browser preview needs support from both peers", () => {
  const options = { ...filmHandlers, browserPreview: true };
  const features = ["clientRequests", "browserPreview"];
  expect(setup(filmHandlers, false, features).client.features).not.toContain("browserPreview");
  expect(setup(options, false, ["clientRequests"]).client.features).not.toContain("browserPreview");
  expect(setup(options, false, features).client.features).toContain("browserPreview");
});

test("only a negotiated agent page capture can return a large JPEG and late pictures are dropped", async () => {
  const features = ["clientRequests", "browserActions", "browserOpen", "browserScreenshot"];
  const handlers = { ...filmHandlers, browserOpen: { open: vi.fn(), release: vi.fn() } };
  const input = clientMethodExamples["browser.screenshot"].params[0]!;
  const request = { type: "request", id: 1, method: "browser.screenshot", params: input } as const;
  const picture = "/9j/" + "A".repeat((maxPictureBytes / 3) * 4 - 4);
  const result = { width: 800, height: 600, picture };
  const spec = clientMethods["browser.screenshot"];
  expect(spec.params.safeParse({ ...input, extra: true }).success).toBe(false);
  for (const patch of [
    { width: 0 },
    { height: 1.5 },
    { picture: "AAAA" },
    { picture: "/9j/!" },
    { picture: picture + "AAAA" },
  ])
    expect(spec.result.safeParse({ ...result, ...patch }).success).toBe(false);
  expect(maxVisualReplyBytes).toBe(512 * 1024);
  expect(maxPictureBytes).toBe(300 * 1024);
  expect(setup(handlers, false, features).client.hello.features).not.toContain("browserScreenshot");
  const browserScreenshot = vi.fn(async (_params: unknown, _signal: AbortSignal) => result);
  const capable = { ...handlers, browserScreenshot };
  const old = setup(capable, false, features.slice(0, -1));
  old.send(request);
  expect(old.messages.at(-1)).toMatchObject({ error: { code: "unsupported" } });
  expect(browserScreenshot).not.toHaveBeenCalled();
  const both = setup(capable, false, features);
  both.send(request);
  await vi.waitFor(() => expect(both.messages.at(-1)).toEqual({ type: "reply", id: 1, result }));
  const late = deferredPage<typeof result>();
  browserScreenshot.mockReturnValueOnce(late.promise);
  both.send({ ...request, id: 2 });
  await vi.waitFor(() => expect(browserScreenshot).toHaveBeenCalledTimes(2));
  both.send(cancel(2));
  expect(browserScreenshot.mock.calls[1]![1].aborted).toBe(true);
  late.resolve(result);
  await late.promise;
  await Promise.resolve();
  expect(both.messages.at(-1)).toMatchObject({ id: 1 });
});
