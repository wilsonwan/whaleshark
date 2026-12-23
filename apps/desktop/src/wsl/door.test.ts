import { once } from "node:events";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import type { ForwardEndpoint } from "@whaleshark/protocol";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { Door } from "./door";

const closing: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const close of closing.splice(0)) close();
});

async function fixture(own = ["127.0.0.1", "127.0.0.2"]) {
  const probe = createServer().listen(0, "0.0.0.0");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => probe.close(done));
  const opened: ForwardEndpoint[] = [];
  const door = new Door({
    through: () => (endpoint) => {
      opened.push(endpoint);
      return { result: Promise.resolve("ok"), reset: () => endpoint.destroy() };
    },
    own: () => own,
    port,
    log: () => {},
  });
  closing.push(() => door.close());
  expect(await door.open()).toBe("open");
  const dial = async (from = "127.0.0.1", to = "127.0.0.1"): Promise<Socket> => {
    const socket = connect({ port, host: to, localAddress: from });
    socket.on("error", () => {});
    closing.push(() => socket.destroy());
    await once(socket, "connect");
    return socket;
  };
  return { door, dial, opened };
}

test("one address takes eight places, and another one still gets in", async () => {
  const { dial, opened } = await fixture();
  const first: Socket[] = [];
  for (let i = 0; i < 8; i++) first.push(await dial());
  await vi.waitFor(() => expect(opened).toHaveLength(8));
  const ninth = await dial();
  await once(ninth, "close");
  await dial("127.0.0.3");
  await vi.waitFor(() => expect(opened).toHaveLength(9));
  const left = once(first[0]!, "close");
  opened[0]!.destroy();
  await left;
  await dial();
  await vi.waitFor(() => expect(opened).toHaveLength(10));
});

test("a connection to an address that phones were not given ends", async () => {
  const { dial, opened } = await fixture(["127.0.0.1"]);
  await once(await dial("127.0.0.1", "127.0.0.2"), "close");
  expect(opened).toEqual([]);
});

test("a connection that says nothing gives its place back", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { dial, opened } = await fixture();
  const silent = await dial();
  const speaking = await dial();
  speaking.write("SSH-2.0-phone\r\n");
  await vi.waitFor(() => expect(opened).toHaveLength(2));
  await new Promise<void>((done) =>
    opened[1]!.read(100, (bytes) => {
      expect(bytes?.length).toBe(15);
      done();
    }),
  );
  const ended = once(silent, "close");
  vi.advanceTimersByTime(5_000);
  await ended;
  expect(speaking.destroyed).toBe(false);
});
