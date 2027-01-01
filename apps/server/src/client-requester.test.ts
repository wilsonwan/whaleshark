import {
  encodeDataFrame,
  encodeMessage,
  maxVisualReplyBytes,
  maxUploadTransfer,
  preamble,
  type Reply,
} from "@whaleshark/protocol";
import { test, expect, vi } from "vite-plus/test";
import type { ClientRequester } from "./connection.ts";
import { setupConnection, setupHandlers } from "./test-connection.ts";
import { clientHello } from "./test-support.ts";

const params = { session: "s", generation: "a".repeat(32), part: "text" as const, from: 0 };
const result = {
  part: "text",
  url: "http://127.0.0.1/",
  title: "Page",
  text: "ok",
  next: null,
  truncated: false,
};
function setup(features = ["clientRequests"]) {
  let requester!: ClientRequester;
  let fail = false;
  const handlers = setupHandlers({});
  const connected = handlers.connected;
  handlers.connected = (peer) => {
    requester = peer.requester!;
    return connected?.(peer) ?? (() => {});
  };
  const peer = setupConnection({ handlers, failWrites: () => fail });
  peer.connection.receive(Buffer.concat([preamble, encodeMessage({ ...clientHello(), features })]));
  return {
    ...peer,
    requester,
    fail: () => {
      fail = true;
    },
    reply: (reply: Reply) => peer.connection.receive(encodeMessage(reply)),
    read: (session = "s", signal = new AbortController().signal) =>
      requester.read({ ...params, session }, signal),
  };
}

test("ordinary requests and reverse calls are independent and unknown result fields stay on the wire", async () => {
  const { read, reply, request, sent, clock } = setup();
  const first = read();
  request(0, "ping");
  expect(sent.slice(1)).toEqual([
    { type: "request", method: "browser.read", id: 0, params },
    { type: "reply", id: 0, result: {} },
  ]);
  reply({ type: "reply", id: 1, result: {} });
  reply({ type: "reply", id: 0, result: { ...result, other: "private" } });
  await expect(first).resolves.toEqual(result);
  const second = read();
  reply({ type: "reply", id: 0, result });
  reply({ type: "reply", id: 1, error: { code: "made_up", message: "private" } });
  await expect(second).rejects.toMatchObject({
    code: "browser_unavailable",
    message: expect.not.stringContaining("private"),
  });
  expect(clock.pending).toBe(0);
});

test("oversize and malformed results, invalid params and oversized announcements never reach consumers", async () => {
  const { read, reply, request, sent, logs } = setup();
  await expect(read("")).rejects.toMatchObject({ code: "browser_unavailable" });
  for (const [id, patch] of [
    { next: 0 },
    { text: "😀".repeat(2048) },
    { future: "x".repeat(16384) },
  ].entries()) {
    const call = read();
    reply({ type: "reply", id, result: { ...result, ...patch } });
    await expect(call).rejects.toMatchObject({ code: "browser_unavailable" });
  }
  request(0, "browser.announce", { ...params, shared: true, future: "x".repeat(16384) });
  expect(sent.at(-1)).toMatchObject({ error: { code: "invalid_params" } });
  expect(logs).toEqual([]);
});

test("limits apply per connection and cancellation frees a slot before a late reply", async () => {
  const { read, reply, sent, clock, connection } = setup();
  const controller = new AbortController();
  const cancelled = read("a", controller.signal);
  await expect(read("a")).rejects.toMatchObject({ code: "limit_reached" });
  const calls = ["b", "c", "d"].map((session) => read(session));
  await expect(read("e")).rejects.toMatchObject({ code: "limit_reached" });
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ code: "browser_unavailable" });
  expect(sent.at(-1)).toEqual({ type: "event", name: "browser.cancel", data: { id: 0 } });
  reply({ type: "reply", id: 0, result });
  clock.advance(14999);
  expect(clock.pending).toBe(3);
  const later = read("e");
  clock.advance(1);
  for (const call of calls) await expect(call).rejects.toMatchObject({ code: "timed_out" });
  expect(sent.slice(-3)).toEqual(
    [1, 2, 3].map((id) => ({ type: "event", name: "browser.cancel", data: { id } })),
  );
  connection.stop(true);
  await expect(later).rejects.toMatchObject({ code: "browser_unavailable" });
  expect(clock.pending).toBe(0);
  await expect(read()).rejects.toMatchObject({ code: "browser_unavailable" });
});

test("no negotiation, pre-abort and failed writes leave no wait", async () => {
  const old = setup([]);
  await expect(old.read()).rejects.toMatchObject({ code: "browser_unavailable" });
  old.request(1, "browser.announce", { ...params, shared: true });
  expect(old.sent.at(-1)).toMatchObject({ error: { code: "unsupported" } });
  const { read, fail, clock, connection, sent } = setup();
  await expect(read("s", AbortSignal.abort())).rejects.toMatchObject({
    code: "browser_unavailable",
  });
  expect(sent).toHaveLength(1);
  fail();
  await expect(read()).rejects.toMatchObject({ code: "browser_unavailable" });
  expect(connection.state).toBe("closed");
  expect(clock.pending).toBe(0);
});

test("a valid small result cannot bypass the reply envelope limit", async () => {
  const { read, connection } = setup();
  for (const id of [0, 1]) {
    const reply = { type: "reply" as const, id, result, future: "" };
    reply.future = "x".repeat(16384 + id - encodeMessage(reply).length);
    const call = read();
    connection.receive(encodeMessage(reply));
    if (id === 0) await expect(call).resolves.toEqual(result);
    else await expect(call).rejects.toMatchObject({ code: "browser_unavailable" });
  }
});

test("reverse ids stop at the last safe integer without wrapping", async () => {
  const { read, reply, sent, connection } = setup();
  const first = read();
  reply({ type: "reply", id: 0, result });
  await first;
  const limited = Object.setPrototypeOf(Number.bind(null), Number);
  Object.defineProperty(limited, "MAX_SAFE_INTEGER", { value: 1 });
  function readAtLimit() {
    vi.stubGlobal("Number", limited);
    try {
      return read();
    } finally {
      vi.unstubAllGlobals();
    }
  }
  const last = readAtLimit();
  reply({ type: "reply", id: 1, result });
  await expect(last).resolves.toEqual(result);
  const excess = readAtLimit();
  connection.closed();
  await expect(excess).rejects.toMatchObject({ code: "limit_reached" });
  expect(sent.filter((message) => message.type === "request").map((message) => message.id)).toEqual(
    [0, 1],
  );
});

test("opening a page requires all three features, shares the read limit and releases only this generation", async () => {
  const features = ["clientRequests", "browserActions", "browserOpen"];
  const share = { session: params.session, generation: params.generation };
  const input = { ...share, page: "b".repeat(32), url: "http://localhost:5000/" };
  const controller = new AbortController();
  const { signal } = controller;
  for (const missing of features) {
    const old = setup(features.filter((item) => item !== missing));
    await expect(old.requester.open!(input, signal)).rejects.toHaveProperty("code");
    old.requester.release!(share);
    expect(old.sent).toHaveLength(1);
  }
  const { requester, sent, read, reply, clock } = setup(features);
  await expect(
    requester.open!({ ...input, url: "https://example.test/" }, signal),
  ).rejects.toMatchObject({ code: "not_allowed" });
  expect(sent).toHaveLength(1);
  const dispatched = vi.fn();
  const opening = requester.open!(input, signal, dispatched);
  expect(sent.at(-1)).toEqual({ type: "request", method: "browser.open", id: 0, params: input });
  expect(dispatched).toHaveBeenCalledOnce();
  await expect(read()).rejects.toMatchObject({ code: "limit_reached" });
  const data = { url: "http://127.0.0.1:5000/", title: "Ready" };
  reply({ type: "reply", id: 0, result: { ...data, other: "untrusted" } });
  await expect(opening).resolves.toEqual(data);
  const bad = requester.open!(input, signal);
  reply({ type: "reply", id: 1, result: { ...data, url: data.url + "?private" } });
  await expect(bad).rejects.toMatchObject({ code: "browser_unavailable" });
  const elsewhere = requester.open!(input, signal);
  reply({ type: "reply", id: 2, result: { ...data, url: "http://127.0.0.1:3000/" } });
  await expect(elsewhere).rejects.toMatchObject({ code: "browser_unavailable" });
  const pending = requester.open!(input, signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: "browser_unavailable" });
  expect(sent.at(-1)).toEqual({ type: "event", name: "browser.cancel", data: { id: 3 } });
  reply({ type: "reply", id: 3, result: data });
  expect(clock.pending).toBe(0);
  requester.release!(share);
  expect(sent.at(-1)).toEqual({ type: "event", name: "browser.release", data: share });
});

test("actions require both features, share the read slot and redact untrusted errors", async () => {
  const signal = new AbortController().signal;
  const action = {
    session: params.session,
    generation: params.generation,
    input: { document: "d".repeat(32), action: "reload" as const },
  };
  for (const features of [[], ["clientRequests"], ["browserActions"]]) {
    const { requester, sent } = setup(features);
    await expect(requester.act!(action, signal)).rejects.toMatchObject({
      code: "browser_unavailable",
    });
    await expect(requester.read({ ...params, part: "outline" }, signal)).rejects.toMatchObject({
      code: "browser_unavailable",
    });
    expect(sent).toHaveLength(1);
  }
  const { requester, sent, read, reply, clock } = setup(["clientRequests", "browserActions"]);
  const pending = requester.act!(action, signal);
  expect(sent.at(-1)).toEqual({ type: "request", method: "browser.act", id: 0, params: action });
  await expect(read()).rejects.toMatchObject({ code: "limit_reached" });
  reply({ type: "reply", id: 0, error: { code: "not_found", message: "private" } });
  await expect(pending).rejects.toMatchObject({
    code: "not_found",
    message: expect.not.stringContaining("private"),
  });
  const late = requester.act!(action, signal);
  clock.advance(15_000);
  await expect(late).rejects.toMatchObject({ code: "timed_out" });
  reply({ type: "reply", id: 1, result: { url: result.url, title: "test", changed: false } });
  expect(sent.filter((message) => message.type === "request")).toHaveLength(2);
});

const page = { session: "s", page: "p", width: 360, pictureHeight: 1200 };
const drawn = {
  state: "drawn",
  scheme: "light",
  errors: [],
  moreErrors: 0,
  height: 300,
  contentWidth: 360,
  picture: "/9j/" + "A".repeat(400_000),
} as const;

test("a check of a visual takes a picture, up to its own limit", async () => {
  const { requester, reply, sent } = setup(["visualChecks"]);
  const check = () => requester.checkVisual!(page, new AbortController().signal);
  const first = check();
  expect(sent.at(-1)).toEqual({ type: "request", method: "visual.check", id: 0, params: page });
  reply({ type: "reply", id: 0, result: drawn });
  await expect(first).resolves.toEqual(drawn);
  for (const [index, result] of [
    { ...drawn, picture: "iVBORw0KGgo=" },
    { ...drawn, picture: "/9j/" + "A".repeat(410_000) },
    { ...drawn, other: "x".repeat(200_000) },
  ].entries()) {
    const call = check();
    reply({ type: "reply", id: index + 1, result });
    await expect(call).rejects.toMatchObject({ code: "browser_unavailable" });
  }
});

test("checks of visuals do not share the browser's limits, and end sooner", async () => {
  const { requester, read, clock, sent } = setup(["clientRequests", "visualChecks"]);
  const { signal } = new AbortController();
  const check = () => requester.checkVisual!(page, signal);
  const reads = ["a", "b", "c", "d"].map((session) => read(session).catch(() => {}));
  const checks = [check(), check(), check(), check()];
  await expect(check()).rejects.toMatchObject({ code: "limit_reached" });
  clock.advance(10_000);
  for (const call of checks) await expect(call).rejects.toMatchObject({ code: "timed_out" });
  expect(sent.at(-1)).toEqual({ type: "event", name: "browser.cancel", data: { id: 7 } });
  expect(clock.pending).toBe(4);
  clock.advance(5000);
  await Promise.all(reads);
});

test("an app that did not offer it is never asked to check a visual", async () => {
  const { requester, sent } = setup(["clientRequests"]);
  await expect(requester.checkVisual!(page, new AbortController().signal)).rejects.toMatchObject({
    code: "browser_unavailable",
  });
  expect(sent).toHaveLength(1);
});

test("a film takes the data of its own transfer until it is closed", async () => {
  const features = ["clientRequests", "browserActions", "browserFilm"];
  const { requester, reply, sent, connection } = setup(features);
  const take = vi.fn((data: Uint8Array) => [...data]);
  const share = { session: "s", generation: params.generation };
  const film = requester.film!(share, take, new AbortController().signal);
  const { transfer } = film;
  expect(transfer).toBeGreaterThan(maxUploadTransfer);
  expect(sent.at(-1)).toMatchObject({ method: "browser.film", params: { ...share, transfer } });
  connection.receive(Buffer.from(encodeDataFrame(transfer, new Uint8Array([1]))));
  reply({ type: "reply", id: 0, result: {} });
  await film.began;
  connection.receive(Buffer.from(encodeDataFrame(transfer, new Uint8Array([2]))));
  film.ask();
  expect(sent.at(-1)).toEqual({ type: "event", name: "browser.endFilm", data: { transfer } });
  film.close();
  connection.receive(Buffer.from(encodeDataFrame(transfer, new Uint8Array([3]))));
  expect(take.mock.results.map(({ value }) => value as number[])).toEqual([[1], [2]]);
  expect(connection.state).toBe("open");
});

test("an app that did not offer films is never asked for one", () => {
  const { requester, sent } = setup(["clientRequests", "browserActions"]);
  const film = () =>
    requester.film!(
      { session: "s", generation: params.generation },
      () => {},
      new AbortController().signal,
    );
  expect(film).toThrow(expect.objectContaining({ code: "browser_unavailable" }));
  expect(sent).toHaveLength(1);
});

test("screenshot replies have a separate envelope limit and require the desktop feature", async () => {
  const features = ["clientRequests", "browserActions", "browserOpen"];
  const input = {
    session: params.session,
    generation: params.generation,
    document: "e".repeat(32),
  };
  const old = setup(features);
  const signal = new AbortController().signal;
  await expect(old.requester.screenshot!(input, signal)).rejects.toMatchObject({
    code: "browser_unavailable",
  });
  expect(old.sent).toHaveLength(1);
  const { requester, connection, sent, logs } = setup([...features, "browserScreenshot"]);
  const result = { width: 800, height: 600, picture: "/9j/" + "A".repeat(400000) };
  for (const id of [0, 1]) {
    const call = requester.screenshot!(input, signal);
    expect(sent.at(-1)).toEqual({
      type: "request",
      method: "browser.screenshot",
      params: input,
      id,
    });
    const answer = { type: "reply" as const, id, result, extra: "" };
    answer.extra = "a".repeat(maxVisualReplyBytes + id - encodeMessage(answer).length);
    connection.receive(encodeMessage(answer));
    if (id === 0) await expect(call).resolves.toEqual(result);
    else await expect(call).rejects.toMatchObject({ code: "browser_unavailable" });
  }
  expect(logs.join(" ")).not.toContain(result.picture);
});
