import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  preamble,
  protocolMajor,
  type BrowserReadParams,
  type BrowserReadResult,
} from "@whaleshark/protocol";
import type { FilmedLine } from "./shares";
import { ServerConnection, type OpenBrowser } from "../server-connection";
import { FakeSocket } from "../fake-socket";

const session = "🐋".repeat(200);
const entity = {
  kind: "session",
  id: session,
  seq: 1,
  data: { agent: "fixture", project: "p", title: "", state: "idle", created: 1, lastActivity: 1 },
};
const settle = () => vi.advanceTimersByTimeAsync(0);
afterEach(() => vi.useRealTimers());
async function setup(
  features = ["clientRequests", "portForwardStreams"],
  machine = "aaaaaaaaaaaa",
  knownSession = true,
) {
  vi.useFakeTimers();
  let socket!: FakeSocket;
  const openBrowser = vi.fn<OpenBrowser>(async () => ({
    url: "http://127.0.0.1/",
    title: "Preview",
  }));
  const connection = new ServerConnection({
    machine,
    openBrowser,
    socket: "test",
    app: { name: "test", version: "1" },
    portForwardStreams: true,
    openCarrier(events) {
      socket = new FakeSocket(events);
      return {
        write: (bytes) => socket.write(bytes),
        unsentBytes: () => 0,
        close: () => {
          socket.closed = true;
        },
      };
    },
  });
  connection.start();
  function hello() {
    socket.accept();
    socket.events.data(preamble);
    socket.send({
      type: "hello",
      protocol: protocolMajor,
      features,
      app: { name: "test", version: "1" },
    });
  }
  hello();
  await settle();
  const last = () => socket.requests().at(-1)!;
  const reply = (result: Record<string, unknown>, id = last().id) =>
    socket.send({ type: "reply", id, result });
  if (knownSession) {
    connection.directory.watch();
    reply({ epoch: "e", seq: 1, reset: true, entities: [entity] });
    await settle();
  }
  const agents = async (tools?: boolean) => {
    const result = connection.request("agents.list", {});
    reply({
      agents: [
        { id: "fixture", name: "Fixture", version: null, message: null, state: "ready", tools },
      ],
    });
    await result;
  };
  const update = vi.fn();
  const result: BrowserReadResult = {
    part: "text",
    title: "",
    url: "http://127.0.0.1/",
    text: "visible",
    next: null,
    truncated: false,
  };
  const read = vi.fn(async () => result);
  const start = () => connection.browser?.(session, "fixture", read, update);
  const params = () => last().params as BrowserReadParams;
  const request = async (id: number, generation: string) => {
    socket.send({
      type: "request",
      method: "browser.read",
      id,
      params: { session, generation, part: "text", from: 0 },
    });
    await settle();
    return socket.received.at(-1);
  };
  return {
    hello,
    openBrowser,
    connection,
    socket,
    last,
    params,
    request,
    read,
    reply,
    update,
    start,
    agents,
    result,
  };
}

test("a picture stays with the agent generation that started it", async () => {
  const peer = await setup([
    "clientRequests",
    "browserActions",
    "browserOpen",
    "browserScreenshot",
  ]);
  const generation = "a".repeat(32);
  const document = "b".repeat(32);
  const params = { session, generation, document };
  const act = vi.fn(async () => ({ url: peer.result.url, title: "", changed: false }));
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const capture = vi.fn(async () => {
    await pending;
    return { width: 8, height: 8, picture: "/9j/2Q==" };
  });
  const stop = peer.connection.browser?.(
    session,
    "fixture",
    peer.read,
    peer.update,
    act,
    undefined,
    generation,
    capture,
  );
  expect(stop).toBeDefined();
  for (const [id, input] of [
    { ...params, session: "other" },
    { ...params, generation: "f".repeat(32) },
    params,
  ].entries()) {
    peer.socket.send({ type: "request", method: "browser.screenshot", id, params: input });
    await settle();
    if (id < 2)
      expect(peer.socket.received.at(-1)).toMatchObject({
        id,
        error: { code: "browser_not_shared" },
      });
  }
  expect(capture).toHaveBeenCalledExactlyOnceWith(params, expect.any(AbortSignal));
  stop?.("retained");
  finish();
  await settle();
  expect(peer.socket.received.at(-1)).toMatchObject({
    id: 2,
    error: { code: "browser_not_shared" },
  });
});

test("open uses the connected session and agent, and a release can retire only its own generation", async () => {
  const peer = await setup(["clientRequests", "browserActions", "browserOpen"]);
  const generation = "a".repeat(32);
  const params = { session, generation, page: "c".repeat(32), url: "http://localhost/" };
  peer.socket.send({ type: "request", id: 1, method: "browser.open", params });
  await settle();
  expect(peer.openBrowser).toHaveBeenCalledExactlyOnceWith(
    peer.connection.machine,
    peer.connection.liveConnection!,
    "fixture",
    params,
    expect.any(AbortSignal),
  );
  expect(peer.socket.received.at(-1)).toMatchObject({ id: 1, result: { title: "Preview" } });
  const act = vi.fn(async () => ({ url: peer.result.url, title: "", changed: false }));
  const start = () =>
    peer.connection.browser?.(
      session,
      "fixture",
      peer.read,
      peer.update,
      act,
      undefined,
      generation,
    );
  const stop = start();
  expect(stop).toBeDefined();
  expect(peer.update).toHaveBeenCalledExactlyOnceWith("shared");
  expect(start()).toBeUndefined();
  expect(peer.socket.requests().some((r) => r.method === "browser.announce")).toBe(false);
  peer.socket.send({
    type: "event",
    name: "browser.release",
    data: { session, generation: "b".repeat(32) },
  });
  expect(await peer.request(2, generation)).toMatchObject({ result: { text: "visible" } });
  peer.socket.send({ type: "event", name: "browser.release", data: { session, generation } });
  expect(await peer.request(3, generation)).toMatchObject({
    error: { code: "browser_not_shared" },
  });
  expect(peer.update).toHaveBeenLastCalledWith("stopped");
  expect(peer.socket.requests().some((r) => r.method === "browser.announce")).toBe(false);
  peer.connection.close();
});

test.each([true, false])(
  "an agent open waits for the directory and honours cancellation (%s)",
  async (cancel) => {
    const peer = await setup(["clientRequests", "browserActions", "browserOpen"], "local", false);
    const params = {
      session,
      generation: "a".repeat(32),
      page: "b".repeat(32),
      url: "http://localhost/",
    };
    peer.socket.send({ type: "request", id: 1, method: "browser.open", params });
    await settle();
    expect(peer.last().method).toBe("directory.subscribe");
    expect(peer.openBrowser).not.toHaveBeenCalled();
    if (cancel) peer.socket.send({ type: "event", name: "browser.cancel", data: { id: 1 } });
    peer.reply({ epoch: "e", seq: 1, reset: true, entities: [entity] });
    await settle();
    expect(peer.openBrowser).toHaveBeenCalledTimes(cancel ? 0 : 1);
    peer.connection.close();
  },
);

test("a new agent generation never reads from the personal share it replaces", async () => {
  const peer = await setup(["clientRequests", "browserActions", "browserOpen"]);
  await peer.agents(true);
  peer.start();
  const personal = peer.params().generation;
  peer.reply({});
  await settle();
  const generation = "9".repeat(32);
  const update = vi.fn();
  const read = vi.fn(async () => ({ ...peer.result, text: "Agent page" }));
  const stop = peer.connection.browser?.(
    session,
    "fixture",
    read,
    update,
    vi.fn(),
    undefined,
    generation,
  );
  expect(update).toHaveBeenCalledExactlyOnceWith("shared");
  expect(await peer.request(1, generation)).toMatchObject({ result: { text: "Agent page" } });
  peer.socket.send({
    type: "event",
    name: "browser.release",
    data: { session, generation: personal },
  });
  expect(peer.update).toHaveBeenLastCalledWith("stopped");
  expect(await peer.request(2, personal)).toMatchObject({ error: { code: "browser_not_shared" } });
  expect(await peer.request(3, generation)).toMatchObject({ result: { text: "Agent page" } });
  expect(peer.read).not.toHaveBeenCalled();
  stop!();
  expect(await peer.request(4, generation)).toMatchObject({
    error: { code: "browser_not_shared" },
  });
  peer.connection.close();
});

test("a person can stop an agent page even without visiting the list of agents", async () => {
  const peer = await setup(["clientRequests", "browserActions", "browserOpen"]);
  const generation = "e".repeat(32);
  const stop = peer.connection.browser?.(
    session,
    "fixture",
    peer.read,
    peer.update,
    vi.fn(),
    undefined,
    generation,
  );
  expect(stop).toBeDefined();
  const close = stop!("retained");
  expect(peer.params()).toEqual({ session, generation, shared: false, retained: true });
  expect(await peer.request(1, generation)).toMatchObject({
    error: { code: "browser_not_shared" },
  });
  expect(close).toBeTypeOf("function");
  if (close) close(true);
  expect(peer.params()).toEqual({ session, generation, shared: false });
  expect(peer.update.mock.calls).toEqual([["shared"], ["stopped"]]);
  peer.connection.close();
});

test("a desktop negotiates streams independently and only the owning generation reads after acknowledgement", async () => {
  const old = await setup(["portForwardStreams"]);
  expect(old.connection.browser).toBeUndefined();
  old.connection.close();
  const b = await setup();
  expect(b.connection.forwardClient).toBeDefined();
  for (const tools of [undefined, false]) {
    await b.agents(tools);
    expect(b.start()).toBeUndefined();
  }
  await b.agents(true);
  expect(b.connection.browser?.(session, "other", b.read, b.update)).toBeUndefined();
  const stop = b.start()!;
  const { generation } = b.params();
  expect(generation).toMatch(/^[a-f0-9]{32}$/);
  expect(b.last()).toMatchObject({ method: "browser.announce", params: { session, shared: true } });
  expect(await b.request(1, generation)).toMatchObject({ error: { code: "browser_not_shared" } });
  b.reply({});
  await settle();
  expect(b.update).toHaveBeenCalledWith("shared");
  expect(await b.request(2, "0".repeat(32))).toMatchObject({
    error: { code: "browser_not_shared" },
  });
  expect(await b.request(3, generation)).toMatchObject({ result: { text: "visible" } });
  stop();
  expect(b.params()).toEqual({ session, generation, shared: false });
  expect(await b.request(4, generation)).toMatchObject({ error: { code: "browser_not_shared" } });
  expect(b.read).toHaveBeenCalledOnce();
  b.connection.close();
});

test("Off beats a late On and an unanswered announcement withdraws its own generation", async () => {
  const b = await setup();
  await b.agents(true);
  const stop = b.start()!;
  const first = b.last();
  stop();
  b.start();
  const second = b.params();
  expect(second.generation).not.toBe((first.params as BrowserReadParams).generation);
  b.reply({}, first.id);
  await vi.advanceTimersByTimeAsync(15000);
  expect(b.update.mock.calls).toEqual([["stopped"], ["failed"]]);
  expect(b.params()).toEqual({ ...second, shared: false });
  expect(await b.request(1, second.generation)).toMatchObject({
    error: { code: "browser_not_shared" },
  });
  b.connection.close();
});

test.each(["agent", "archive", "disconnect", "tools"])(
  "an acknowledged share ends on %s and never revives",
  async (reason) => {
    const b = await setup();
    await b.agents(true);
    b.start();
    const { generation } = b.params();
    b.reply({});
    await settle();
    if (reason === "disconnect") {
      b.socket.end();
      await vi.advanceTimersByTimeAsync(250);
      b.hello();
    } else if (reason === "tools") await b.agents(false);
    else
      b.socket.send({
        type: "event",
        name: "directory.changed",
        data: {
          epoch: "e",
          previous: 1,
          seq: 2,
          entities: [
            {
              ...entity,
              seq: 2,
              data: {
                ...entity.data,
                ...(reason === "agent" ? { agent: "other" } : { archivedAt: 2 }),
              },
            },
          ],
        },
      });
    await settle();
    expect(b.update.mock.calls).toEqual([["shared"], ["stopped"]]);
    expect(await b.request(1, generation)).toMatchObject({ error: { code: "browser_not_shared" } });
    b.connection.close();
  },
);

test("equal session suffixes on two machines never share consent or late results", async () => {
  const first = await setup(["clientRequests"]);
  const second = await setup(["clientRequests"], "bbbbbbbbbbbb");
  await first.agents(true);
  await second.agents(true);
  const stop = first.start()!;
  const { generation } = first.params();
  first.reply({});
  await settle();
  expect(await second.request(1, generation)).toMatchObject({
    error: { code: "browser_not_shared" },
  });
  second.start();
  const other = second.params().generation;
  second.reply({});
  await settle();
  expect(await second.request(2, generation)).toMatchObject({
    error: { code: "browser_not_shared" },
  });
  expect(second.read).not.toHaveBeenCalled();
  let finish!: (result: typeof first.result) => void;
  first.read.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await first.request(1, generation);
  stop();
  first.start();
  first.reply({});
  finish(first.result);
  await settle();
  expect(first.socket.received.at(-1)).toMatchObject({
    id: 1,
    error: { code: "browser_not_shared" },
  });
  expect(await second.request(3, other)).toMatchObject({ result: second.result });
  first.connection.close();
  second.connection.close();
});

test("Off discards an acknowledgement already received before its continuation runs", async () => {
  const b = await setup();
  await b.agents(true);
  const stop = b.start()!;
  const { generation } = b.params();
  b.reply({});
  stop();
  await settle();
  expect(b.update.mock.calls).toEqual([["stopped"]]);
  expect(await b.request(1, generation)).toMatchObject({ error: { code: "browser_not_shared" } });
  b.connection.close();
});

test("control needs both features and explicit consent, and a mode change retires the generation", async () => {
  for (const features of [
    ["browserActions"],
    ["clientRequests"],
    ["browserActions", "clientRequests"],
  ]) {
    const peer = await setup(features);
    await peer.agents(true);
    const act = vi.fn(async () => ({ url: peer.result.url, title: "", changed: false }));
    const start = () => peer.connection.browser?.(session, "fixture", peer.read, peer.update, act);
    if (features.length === 1) {
      expect(start()).toBeUndefined();
      peer.connection.close();
      continue;
    }
    const offer = peer.start()!;
    const call = async (id: number, generation: string) => {
      peer.socket.send({
        type: "request",
        id,
        method: "browser.act",
        params: { session, generation, input: { action: "reload", document: "f".repeat(32) } },
      });
      await settle();
      return peer.socket.received.at(-1);
    };
    const old = peer.params().generation;
    peer.reply({});
    await settle();
    expect(await call(1, old)).toMatchObject({ error: { code: "browser_not_shared" } });
    offer();
    const stop = start();
    expect(stop).toBeDefined();
    const { generation } = peer.params();
    expect(peer.params()).toMatchObject({ shared: true, actions: true });
    peer.reply({});
    await settle();
    expect(await call(2, old)).toMatchObject({ error: { code: "browser_not_shared" } });
    expect(await call(3, generation)).toMatchObject({ result: { changed: false } });
    peer.socket.send({
      type: "event",
      name: "directory.changed",
      data: {
        epoch: "e",
        previous: 1,
        seq: 2,
        entities: [{ ...entity, seq: 2, data: { ...entity.data, mode: "ask" } }],
      },
    });
    await settle();
    expect(peer.update).toHaveBeenLastCalledWith("stopped");
    expect(await call(4, generation)).toMatchObject({ error: { code: "browser_not_shared" } });
    expect(act).toHaveBeenCalledOnce();
    peer.connection.close();
  }
});

test("a text-only share refuses outline before calling the installed reader", async () => {
  const peer = await setup(["clientRequests", "browserActions"]);
  await peer.agents(true);
  peer.start();
  const { generation } = peer.params();
  peer.reply({});
  await settle();
  peer.socket.send({
    type: "request",
    id: 1,
    method: "browser.read",
    params: { session, generation, part: "outline", from: 0 },
  });
  await settle();
  expect(peer.read).not.toHaveBeenCalled();
  expect(peer.socket.received.at(-1)).toMatchObject({ error: { code: "not_allowed" } });
  peer.connection.close();
});

async function filming(features = ["clientRequests", "browserActions", "browserFilm"]) {
  const peer = await setup(features);
  await peer.agents(true);
  const act = vi.fn();
  const finish = vi.fn<() => void>();
  const film = vi.fn(async (_line: FilmedLine, _signal: AbortSignal) => finish);
  const stop = peer.connection.browser!(session, "fixture", peer.read, peer.update, act, film)!;
  const { generation } = peer.params();
  peer.reply({});
  await settle();
  const ask = async (id: number, transfer: number, owned = generation) => {
    peer.socket.send({
      type: "request",
      id,
      method: "browser.film",
      params: { session, generation: owned, transfer },
    });
    await settle();
    return peer.socket.received.at(-1);
  };
  return { ...peer, ask, film, finish, stop, line: () => film.mock.lastCall![0] };
}

test("a film goes to its transfer, and ends when the agent asks and when the page ends it", async () => {
  const peer = await filming();
  expect(await peer.ask(1, 5_000, "0".repeat(32))).toMatchObject({
    error: { code: "browser_not_shared" },
  });
  expect(await peer.ask(2, 5_000)).toEqual({ type: "reply", id: 2, result: {} });
  await peer.line().send(new Uint8Array([1, 2]));
  expect(peer.socket.frames).toEqual([{ transfer: 5_000, data: new Uint8Array([1, 2]) }]);
  const end = (transfer: number) =>
    peer.socket.send({ type: "event", name: "browser.endFilm", data: { transfer } });
  end(4_999);
  expect(peer.finish).not.toHaveBeenCalled();
  end(5_000);
  expect(peer.finish).toHaveBeenCalledOnce();
  peer.line().ended("asked");
  peer.line().ended("person");
  expect(peer.last()).toMatchObject({
    method: "browser.filmEnded",
    params: { transfer: 5_000, reason: "asked" },
  });
  expect(peer.socket.requests().filter(({ method }) => method === "browser.filmEnded")).toEqual([
    peer.last(),
  ]);
  await peer.line().send(new Uint8Array([3]));
  expect(peer.socket.frames).toHaveLength(1);
  peer.connection.close();
});

test("the server gets the last pictures before the person's stop", async () => {
  const peer = await filming();
  await peer.ask(1, 5_000);
  peer.line().stopped();
  expect(peer.last().method).not.toBe("browser.filmEnded");
  await peer.line().send(new Uint8Array([1]));
  expect(peer.socket.frames).toHaveLength(1);
  peer.line().ended("person");
  expect(peer.last()).toMatchObject({
    method: "browser.filmEnded",
    params: { transfer: 5_000, reason: "person" },
  });
  peer.connection.close();
});

test("withdrawal sends a pending stop before ending the share", async () => {
  const peer = await filming();
  await peer.ask(1, 5_000);
  peer.line().stopped();
  await peer.line().send(new Uint8Array([1]));
  expect(peer.socket.frames).toHaveLength(1);
  peer.stop();
  peer.line().ended("person");
  expect(peer.socket.requests().slice(-2)).toMatchObject([
    { method: "browser.filmEnded", params: { transfer: 5_000, reason: "person" } },
    { method: "browser.announce", params: { shared: false } },
  ]);
  peer.connection.close();
});

test("no picture leaves the app once the person shares no more", async () => {
  const peer = await filming();
  await peer.ask(1, 5_000);
  peer.stop();
  await peer.line().send(new Uint8Array([1]));
  peer.line().ended("person");
  expect(peer.socket.frames).toEqual([]);
  expect(peer.last().method).toBe("browser.announce");
  peer.connection.close();
});

test("a film that does not begin tells no reason of its own", async () => {
  const peer = await filming();
  peer.film.mockRejectedValueOnce(new Error("private"));
  const answer = await peer.ask(1, 5_000);
  expect(answer).toMatchObject({ error: { code: "browser_unavailable" } });
  expect(JSON.stringify(answer)).not.toContain("private");
  peer.connection.close();
});

test("a server that did not offer films cannot ask for one", async () => {
  const peer = await filming(["clientRequests", "browserActions"]);
  expect(await peer.ask(1, 5_000)).toMatchObject({ error: { code: "unsupported" } });
  expect(peer.film).not.toHaveBeenCalled();
  peer.connection.close();
});
