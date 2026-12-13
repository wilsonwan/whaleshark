import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  encodeFrame,
  encodeMessage,
  frameKind,
  preamble,
  type Message,
} from "@whaleshark/protocol";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { maxConnections } from "./connections.ts";
import {
  clientHello,
  concatBytes,
  isolatedEnvironment,
  killStartedServers,
  ping,
  RawClient,
  removeIsolatedEnvironment,
  startListening,
  startServer,
  temporaryFolder,
  withTimeout,
  type ServerProcess,
} from "./test-support.ts";

// Each test starts a real server process, which can be slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

afterAll(removeIsolatedEnvironment);

const version = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  }
).version;

const text = new TextEncoder();
const messageFrame = (json: string) => encodeFrame(frameKind.message, text.encode(json));
const header = (length: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(length);
  return bytes;
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let root: string;
let removeRoot: () => Promise<void>;
let server: ServerProcess;
let socketPath: string;
const clients: RawClient[] = [];

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  const dataDir = join(root, "data");
  socketPath = join(dataDir, "server.sock");
  server = await startListening(dataDir);
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.destroy();
  killStartedServers();
  await removeRoot();
});

async function connect(read = true): Promise<RawClient> {
  const client = await RawClient.connect(socketPath, read);
  clients.push(client);
  return client;
}

/** A client that has sent its hello and had a ping answered. */
async function openClient(id = 1): Promise<RawClient> {
  const client = await connect();
  client.hello();
  client.write(ping(id));
  await client.reply(id);
  return client;
}

/** Checks that the server still serves a new client. */
async function stillServes() {
  const client = await openClient(99);
  expect(client.messages.at(-1)).toEqual({ type: "reply", id: 99, result: {} });
  client.destroy();
}

function logLines(pattern: RegExp): string[] {
  return server
    .stderr()
    .split("\n")
    .filter((line) => pattern.test(line));
}

async function stop(): Promise<{ code: number | null; ms: number }> {
  const startedAt = Date.now();
  server.child.kill("SIGTERM");
  const { code } = await withTimeout(server.exited, 10_000, "the server to exit");
  return { code, ms: Date.now() - startedAt };
}

describe("hello and ping", () => {
  test("a new connection first receives the preamble and the server's hello", async () => {
    const client = await connect();
    await client.waitFor((message) => message.type === "hello");
    const hello = {
      type: "hello",
      protocol: 1,
      features: [
        "dictation",
        "portForwardStreams",
        "schedule-checks",
        "clientRequests",
        "browserActions",
      ],
      app: { name: "whaleshark-server", version },
    };
    const expected = concatBytes(preamble, encodeMessage(hello as Message));
    expect(Buffer.concat(client.bytes).subarray(0, expected.length)).toEqual(expected);
    expect(version).toBe("0.0.1");
  });

  test("after the client's hello, ping gets an empty result", async () => {
    const client = await connect();
    client.hello();
    client.write(ping(1));
    expect(await client.reply(1)).toEqual({ type: "reply", id: 1, result: {} });
    expect(client.isClosed).toBe(false);
  });

  test("written one byte at a time, the preamble, hello and ping get the reply", async () => {
    const client = await connect();
    const bytes = concatBytes(preamble, encodeMessage(clientHello()), ping(5));
    for (const byte of bytes) {
      client.write(Uint8Array.of(byte));
      await sleep(1);
    }
    expect(await client.reply(5)).toEqual({ type: "reply", id: 5, result: {} });
  });

  test("written in one write, the preamble, hello and three pings all get replies", async () => {
    const client = await connect();
    client.write(concatBytes(preamble, encodeMessage(clientHello()), ping(1), ping(2), ping(3)));
    for (const id of [1, 2, 3]) {
      expect(await client.reply(id)).toEqual({ type: "reply", id, result: {} });
    }
  });
});

describe("rejections", () => {
  const afterHello = () => concatBytes(preamble, encodeMessage(clientHello()));
  const cases: [string, () => Uint8Array][] = [
    ["an oversized header", () => concatBytes(afterHello(), header(0xffff_ffff))],
    ["a zero-length frame", () => concatBytes(afterHello(), header(0))],
    [
      "a 70 KiB frame before the hello",
      () => concatBytes(preamble, encodeFrame(0x7f, new Uint8Array(70 * 1024))),
    ],
    ["invalid UTF-8", () => concatBytes(afterHello(), encodeFrame(1, Uint8Array.of(0x7b, 0xff)))],
    ["a body that is not an object", () => concatBytes(afterHello(), messageFrame("[]"))],
    ["a string body", () => concatBytes(afterHello(), messageFrame('"hello"'))],
    ["an empty object", () => concatBytes(afterHello(), messageFrame("{}"))],
    ["a number type", () => concatBytes(afterHello(), messageFrame('{"type":7}'))],
    ["1 MiB of [", () => concatBytes(afterHello(), messageFrame("[".repeat(1024 * 1024)))],
    ["a request before the hello", () => concatBytes(preamble, ping(1))],
    ["a second hello", () => concatBytes(afterHello(), encodeMessage(clientHello()))],
    [
      "a request with id -1",
      () => concatBytes(afterHello(), messageFrame('{"type":"request","id":-1,"method":"ping"}')),
    ],
    [
      "a request with id 1.5",
      () => concatBytes(afterHello(), messageFrame('{"type":"request","id":1.5,"method":"ping"}')),
    ],
    [
      'a request with id "1"',
      () => concatBytes(afterHello(), messageFrame('{"type":"request","id":"1","method":"ping"}')),
    ],
    [
      "a hello with 300 feature flags",
      () =>
        concatBytes(
          preamble,
          encodeMessage({
            ...clientHello(),
            features: Array.from({ length: 300 }, (_, i) => `f${i}`),
          }),
        ),
    ],
    [
      "a hello with an app name of 500 characters",
      () =>
        concatBytes(
          preamble,
          encodeMessage({ ...clientHello(), app: { name: "a".repeat(500), version: "1" } }),
        ),
    ],
  ];

  test.each(cases)("%s gets bye with protocol_error and is closed", async (_, bytes) => {
    const client = await connect();
    client.write(bytes());
    const messages = await client.waitForClose();
    expect(messages.map((message) => message.type)).toEqual(["hello", "bye"]);
    expect(messages[1]).toMatchObject({ type: "bye", reason: "protocol_error" });
    expect(logLines(/\(protocol_error\)/)).toHaveLength(1);
    await stillServes();
  });

  test("a 4 GiB header is refused at once, without waiting for its body", async () => {
    const client = await connect();
    client.hello();
    const startedAt = Date.now();
    client.write(header(0xffff_ffff));
    await client.waitFor((message) => message.type === "bye");
    expect(Date.now() - startedAt).toBeLessThan(2000);
    await client.waitForClose();
  });

  test("a 70 KiB frame after the hello is read", async () => {
    const client = await connect();
    client.hello();
    client.write(encodeFrame(0x7f, new Uint8Array(70 * 1024)), ping(2));
    expect(await client.reply(2)).toEqual({ type: "reply", id: 2, result: {} });
  });

  test("a stream without the preamble is closed without a bye", async () => {
    const client = await connect();
    client.write(encodeMessage(clientHello()));
    const messages = await client.waitForClose();
    expect(messages.map((message) => message.type)).toEqual(["hello"]);
    await stillServes();
  });

  test("random bytes close the connection, and the server serves others", async () => {
    const client = await connect();
    const random = Buffer.alloc(4096);
    for (let i = 0; i < random.length; i++) random[i] = (i * 7919 + 13) % 251;
    client.write(random);
    await client.waitForClose();
    await stillServes();
  });
});

describe("oversized replies", () => {
  test("a request whose method name is about 16 MiB ends at most its own connection", async () => {
    const other = await openClient();
    const client = await openClient();
    const overhead = JSON.stringify({ type: "request", id: 2, method: "" }).length;
    const method = "m".repeat(16 * 1024 * 1024 - 1 - overhead);
    client.write(encodeMessage({ type: "request", id: 2, method }));
    await Promise.race([client.reply(2, 10_000), client.closed]);
    other.write(ping(2));
    expect(await other.reply(2)).toEqual({ type: "reply", id: 2, result: {} });
    expect(server.child.exitCode).toBeNull();
    await stillServes();
  });
});

describe("kept open", () => {
  test("an unknown message type is ignored", async () => {
    const client = await openClient();
    client.write(messageFrame('{"type":"something-new"}'), ping(2));
    expect(await client.reply(2)).toEqual({ type: "reply", id: 2, result: {} });
  });

  test("an unknown frame kind is skipped", async () => {
    const client = await openClient();
    client.write(encodeFrame(0x7f, text.encode("binary")), ping(2));
    expect(await client.reply(2)).toEqual({ type: "reply", id: 2, result: {} });
  });

  test("an unknown method gets unknown_method", async () => {
    const client = await openClient();
    client.write(encodeMessage({ type: "request", id: 2, method: "directory.list" }), ping(3));
    expect(await client.reply(2)).toMatchObject({ error: { code: "unknown_method" } });
    expect(await client.reply(3)).toEqual({ type: "reply", id: 3, result: {} });
  });

  test("invalid params get invalid_params, naming the path", async () => {
    const client = await openClient();
    client.write(messageFrame('{"type":"request","id":2,"method":"ping","params":[]}'), ping(3));
    const reply = await client.reply(2);
    expect(reply).toMatchObject({ error: { code: "invalid_params" } });
    expect(reply.type === "reply" && reply.error?.message).toMatch(/\bparams\b/);
    expect(await client.reply(3)).toEqual({ type: "reply", id: 3, result: {} });
  });

  test("a request with an unknown field gets an empty result", async () => {
    const client = await openClient();
    client.write(
      messageFrame('{"type":"request","id":2,"method":"ping","params":{},"extra":true}'),
    );
    expect(await client.reply(2)).toEqual({ type: "reply", id: 2, result: {} });
  });

  test("a hello with feature flags the server does not know opens the connection", async () => {
    const client = await connect();
    client.write(preamble, encodeMessage({ ...clientHello(), features: ["from.the.future"] }));
    client.write(ping(1));
    expect(await client.reply(1)).toEqual({ type: "reply", id: 1, result: {} });
  });

  test("a reply or an event from a client is ignored", async () => {
    const client = await openClient();
    client.write(
      encodeMessage({ type: "reply", id: 1, result: {} }),
      encodeMessage({ type: "event", name: "x", data: {} }),
      ping(2),
    );
    expect(await client.reply(2)).toEqual({ type: "reply", id: 2, result: {} });
  });
});

describe("incompatible", () => {
  test("a hello with major 2 gets the server's hello, then bye with incompatible, and one log line", async () => {
    const client = await connect();
    client.hello(2);
    const messages = await client.waitForClose();
    expect(messages.map((message) => message.type)).toEqual(["hello", "bye"]);
    expect(messages[0]).toMatchObject({ protocol: 1 });
    expect(messages[1]).toMatchObject({ type: "bye", reason: "incompatible" });
    expect(logLines(/\(incompatible\)/)).toEqual([
      'Closed a connection (incompatible): this server speaks protocol 1; the client is "test-client" version "1.0.0" on protocol 2',
    ]);
  });
});

describe("hello timeout", () => {
  test("a silent connection is still open after 1 second", async () => {
    const client = await connect();
    await sleep(1000);
    expect(client.isClosed).toBe(false);
    expect(client.messages.map((message) => message.type)).toEqual(["hello"]);
  });
});

/** The server's resident memory, from /proc. */
function rss(): number {
  const status = readFileSync(`/proc/${server.child.pid}/status`, "utf8");
  return Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1]) * 1024;
}

/**
 * Writes pings without reading until the writes stall, and goes on trying for `ms`. Returns how
 * many pings were written.
 */
async function pingWithoutReading(client: RawClient, ms: number): Promise<number> {
  const until = Date.now() + ms;
  let id = 0;
  let stalled = false;
  while (Date.now() < until) {
    let fits = true;
    for (let i = 0; i < 1000 && fits; i++) fits = client.socket.write(ping(++id));
    if (fits) {
      await new Promise((resolve) => setImmediate(resolve));
      continue;
    }
    const drained = await Promise.race([
      new Promise((resolve) => client.socket.once("drain", () => resolve(true))),
      sleep(Math.max(0, Math.min(500, until - Date.now()))).then(() => false),
    ]);
    if (!drained) stalled = true;
  }
  expect(stalled).toBe(true);
  return id;
}

describe("back-pressure", () => {
  test("a client that does not read stalls only itself, and later gets every reply in order", async () => {
    const reader = await openClient();
    const writer = await connect(false);
    writer.hello();
    const startRss = rss();
    const sending = pingWithoutReading(writer, 3000);
    await sleep(1000);
    // Another client is served while the first one is stalled.
    reader.write(ping(2));
    expect(await reader.reply(2, 2000)).toEqual({ type: "reply", id: 2, result: {} });
    const sent = await sending;
    expect(sent).toBeGreaterThan(10_000);
    // The server holds at most about 1 MiB of output and one frame of input for the stalled
    // client. Its memory stays within 64 MiB of where it started, which leaves room for garbage
    // not yet collected.
    expect(rss() - startRss).toBeLessThan(64 * 1024 * 1024);

    writer.read();
    await writer.waitFor((message) => message.type === "reply" && message.id === sent, 20_000);
    const replies = writer.messages.filter((message) => message.type === "reply");
    expect(replies).toHaveLength(sent);
    expect(replies.every((reply, index) => reply.type === "reply" && reply.id === index + 1)).toBe(
      true,
    );
  });
});

describe("connections", () => {
  test("of 300 clients, 256 are served and 44 get bye with busy", async () => {
    const all = await Promise.all(Array.from({ length: 300 }, () => connect()));
    // A refused client gets its hello and bye at once. A served one gets only the hello.
    await Promise.all(all.map((client) => client.waitFor((message) => message.type === "hello")));
    await sleep(300);
    const busy = all.filter((client) => client.messages.some((message) => message.type === "bye"));
    const served = all.filter((client) => !busy.includes(client));
    expect(busy).toHaveLength(300 - maxConnections);
    expect(served).toHaveLength(maxConnections);
    expect(maxConnections).toBe(256);
    for (const client of busy) {
      expect(client.messages.at(-1)).toMatchObject({ type: "bye", reason: "busy" });
      await client.waitForClose();
    }
    expect(logLines(/\(busy\)/)).toHaveLength(44);
    for (const client of served) {
      client.hello();
      client.write(ping(1));
    }
    await Promise.all(served.map((client) => client.reply(1)));

    // With every place taken, a new client is refused, until a served one closes.
    const refused = await connect();
    await refused.waitForClose();
    expect(refused.messages.at(-1)).toMatchObject({ type: "bye", reason: "busy" });
    served[0]!.destroy();
    await served[0]!.closed;
    await sleep(200);
    await stillServes();
  }, 60_000);
});

describe("stopping", () => {
  test("with 100 clients and one that does not read, SIGTERM says bye to the readers and exits in under 5 seconds", async () => {
    const readers = await Promise.all(Array.from({ length: 100 }, (_, i) => openClient(i + 1)));
    const stalled = await connect(false);
    stalled.hello();
    await pingWithoutReading(stalled, 1500);
    const { code, ms } = await stop();
    expect(code).toBe(0);
    expect(ms).toBeLessThan(5000);
    for (const reader of readers) {
      await reader.waitForClose();
      expect(reader.messages.at(-1)).toMatchObject({ type: "bye", reason: "stopping" });
    }
  }, 60_000);
});

describe("abrupt peers", () => {
  test("a client killed in the middle of a frame does not stop the server, and nothing is logged", async () => {
    const logged = server.stderr();
    const partial = concatBytes(
      preamble,
      encodeMessage(clientHello()),
      ping(1).subarray(0, 10),
    ).toString("base64");
    const child = spawn(
      process.execPath,
      [
        "-e",
        `const s = require("node:net").connect(${JSON.stringify(socketPath)}, () => { s.write(Buffer.from(${JSON.stringify(partial)}, "base64"), () => console.log("written")); });`,
      ],
      { env: isolatedEnvironment(), stdio: ["ignore", "pipe", "ignore"] },
    );
    await new Promise((resolve) => child.stdout.once("data", resolve));
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
    await sleep(300);
    await stillServes();
    expect(server.child.exitCode).toBeNull();
    expect(server.stderr()).toBe(logged);
  });
});

describe("status", () => {
  test("against a running server it exits with 0 and prints the version and protocol", async () => {
    const status = startServer(["status", "--data-dir", join(root, "data")]);
    const { code } = await withTimeout(status.exited, 10_000, "status to exit");
    expect(code).toBe(0);
    expect(status.stdout()).toContain("Server answers: yes\n");
    expect(status.stdout()).toContain(`Server version: ${version}\n`);
    expect(status.stdout()).toContain("Server protocol: 1\n");
  });

  test("against no server it exits with 1", async () => {
    const status = startServer(["status", "--data-dir", join(root, "none")]);
    const { code } = await withTimeout(status.exited, 10_000, "status to exit");
    expect(code).toBe(1);
    expect(status.stdout()).toContain("Server answers: no\n");
  });
});
