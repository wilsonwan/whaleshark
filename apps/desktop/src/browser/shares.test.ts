import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  preamble,
  protocolMajor,
  type BrowserReadParams,
  type BrowserReadResult,
} from "@whaleshark/protocol";
import { ServerConnection } from "../server-connection";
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
) {
  vi.useFakeTimers();
  let socket!: FakeSocket;
  const connection = new ServerConnection({
    machine,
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
  connection.directory.watch();
  reply({ epoch: "e", seq: 1, reset: true, entities: [entity] });
  await settle();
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
  let finish!: (result: BrowserReadResult) => void;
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
