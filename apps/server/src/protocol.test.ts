import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  encodeFrame,
  encodeMessage,
  frameKind,
  preamble,
  type Hello,
  type Message,
} from "@whaleshark/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vite-plus/test";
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

beforeAll(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  const dataDir = join(root, "data");
  socketPath = join(dataDir, "server.sock");
  server = await startListening(dataDir);
});

afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
});

afterAll(async () => {
  killStartedServers();
  await removeRoot();
});

async function connect(read = true, path = socketPath): Promise<RawClient> {
  const client = await RawClient.connect(path, read);
  clients.push(client);
  return client;
}

async function openClient(id = 1, path = socketPath): Promise<RawClient> {
  const client = await connect(true, path);
  client.hello();
  client.write(ping(id));
  await client.reply(id);
  return client;
}

async function stillServes() {
  const client = await openClient(99);
  expect(client.messages.at(-1)).toEqual({ type: "reply", id: 99, result: {} });
  client.destroy();
}

function logFrom(): (pattern: RegExp) => string[] {
  const from = server.stderr().length;
  return (pattern) =>
    server
      .stderr()
      .slice(from)
      .split("\n")
      .filter((line) => pattern.test(line));
}

describe("hello and ping", () => {
  test("a new connection first receives the preamble and the server's hello", async () => {
    const client = await connect();
    const { now } = (await client.waitFor((message) => message.type === "hello")) as Hello;
    const hello = {
      type: "hello",
      protocol: 1,
      features: [
        "dictation",
        "portForwardStreams",
        "schedule-checks",
        "clientRequests",
        "browserActions",
        "project-icons",
        "dictation-engines",
        "audio-attachments",
        "favorites",
        "read-aloud",
        "automation-notifications",
        "session-links",
        "phones",
        "phone-names",
        "visualChecks",
        "grown-items",
        "timeline-edits",
        "agent-fields",
        "phoneDoor",
        "github-sign-in",
        "github-tool",
        "saved-settings",
        "new-folder",
        "other-computers",
        "git-folders",
        "github-repositories",
        "hub",
        "hub-mcp",
        "hub-reach",
        "image-read",
        "session-ports",
        "record",
        "diagnostics",
        "queue-edits",
        "message-keys",
        "changed-variables",
        "changed-settings",
        "queue-actions",
        "record-receiver",
        "guests",
        "guest-notices",
        "guest-loans",
        "guests-outside",
        "change-notices",
        "conversation-search",
        "dictation-recommend",
        "say-instead",
        "shared-projects",
        "side-chats",
        "terminal-read",
        "devices",
        "device-input",
        "device-use",
        "device-start",
        "device-make",
        "device-phones",
        "device-pair",
        "device-tools",
        "builds",
        "build-files",
        "file-names",
        "go-on",
        "sessions-go-on",
        "project-places",
        "skills",
        "project-choices",
        "going-back",
        "keep-runs",
      ],
      app: { name: "whaleshark-server", version },
      now,
    };
    const expected = concatBytes(preamble, encodeMessage(hello as Message));
    expect(Buffer.concat(client.bytes).subarray(0, expected.length)).toEqual(expected);
    expect(version).toBe("0.0.1");
  });

  test("written one byte at a time, the preamble, hello and ping get the reply", async () => {
    const client = await connect();
    const bytes = concatBytes(preamble, encodeMessage(clientHello()), ping(5));
    for (const byte of bytes) {
      await new Promise<void>((resolve, reject) =>
        client.socket.write(Uint8Array.of(byte), (error) => (error ? reject(error) : resolve())),
      );
    }
    expect(await client.reply(5)).toEqual({ type: "reply", id: 5, result: {} });
    expect(client.isClosed).toBe(false);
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
    [
      "a 70 KiB frame before the hello",
      () => concatBytes(preamble, encodeFrame(0x7f, new Uint8Array(70 * 1024))),
    ],
    ["invalid UTF-8", () => concatBytes(afterHello(), encodeFrame(1, Uint8Array.of(0x7b, 0xff)))],
    ["a body that is not an object", () => concatBytes(afterHello(), messageFrame("[]"))],
    ["a request before the hello", () => concatBytes(preamble, ping(1))],
    ["a second hello", () => concatBytes(afterHello(), encodeMessage(clientHello()))],
    [
      "a request with id 1.5",
      () => concatBytes(afterHello(), messageFrame('{"type":"request","id":1.5,"method":"ping"}')),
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
  ];

  test.each(cases)("%s gets bye with protocol_error and is closed", async (_, bytes) => {
    const logLines = logFrom();
    const client = await connect();
    client.write(bytes());
    const messages = await client.waitForClose();
    expect(messages.map((message) => message.type)).toEqual(["hello", "bye"]);
    expect(messages[1]).toMatchObject({ type: "bye", reason: "protocol_error" });
    expect(logLines(/\(protocol_error\)/)).toHaveLength(1);
    await stillServes();
  });

  test("a 70 KiB frame after the hello is read", async () => {
    const client = await connect();
    client.hello();
    client.write(encodeFrame(0x7f, new Uint8Array(70 * 1024)), ping(2));
    expect(await client.reply(2)).toEqual({ type: "reply", id: 2, result: {} });
  });

  test("random bytes without the preamble close the connection without a bye, and the server serves others", async () => {
    const client = await connect();
    const random = Buffer.alloc(4096);
    for (let i = 0; i < random.length; i++) random[i] = (i * 7919 + 13) % 251;
    client.write(random);
    const messages = await client.waitForClose();
    expect(messages.map((message) => message.type)).toEqual(["hello"]);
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
  test("an unknown method gets unknown_method, and invalid params get invalid_params naming the path", async () => {
    const client = await openClient();
    client.write(
      encodeMessage({ type: "request", id: 2, method: "directory.list" }),
      messageFrame('{"type":"request","id":3,"method":"ping","params":[]}'),
      ping(4),
    );
    expect(await client.reply(2)).toMatchObject({ error: { code: "unknown_method" } });
    const invalid = await client.reply(3);
    expect(invalid).toMatchObject({ error: { code: "invalid_params" } });
    expect(invalid.type === "reply" && invalid.error?.message).toMatch(/\bparams\b/);
    expect(await client.reply(4)).toEqual({ type: "reply", id: 4, result: {} });
  });

  test("unknown feature flags, message types, frame kinds and fields, and a client's replies and events, are ignored", async () => {
    const client = await connect();
    client.write(preamble, encodeMessage({ ...clientHello(), features: ["from.the.future"] }));
    client.write(
      messageFrame('{"type":"something-new"}'),
      encodeFrame(0x7f, text.encode("binary")),
      encodeMessage({ type: "reply", id: 1, result: {} }),
      encodeMessage({ type: "event", name: "x", data: {} }),
      messageFrame('{"type":"request","id":2,"method":"ping","params":{},"extra":true}'),
    );
    expect(await client.reply(2)).toEqual({ type: "reply", id: 2, result: {} });
    expect(client.isClosed).toBe(false);
  });
});

function rss(): number {
  const status = readFileSync(`/proc/${server.child.pid}/status`, "utf8");
  return Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1]) * 1024;
}

const roundsWithoutDrain = 100;
let nextRound = 1_000_000;

async function drainsWhileServed(client: RawClient, reader: RawClient): Promise<boolean> {
  let drained = false;
  const onDrain = () => (drained = true);
  client.socket.once("drain", onDrain);
  for (let round = 0; round < roundsWithoutDrain && !drained; round++) {
    const id = nextRound++;
    reader.write(ping(id));
    await reader.reply(id, 20_000);
  }
  client.socket.off("drain", onDrain);
  return drained;
}

/**
 * Pings until the server reads no more from the client, however slow the server is: it answers
 * the reader many times over and still takes nothing. Returns the id of the last ping.
 */
async function pingUntilStalled(client: RawClient, reader: RawClient): Promise<number> {
  let id = 0;
  do {
    while (client.socket.write(ping(++id)));
  } while (await drainsWhileServed(client, reader));
  return id;
}

describe("back-pressure", () => {
  test("a client that does not read stalls only itself, and later gets every reply in order", async () => {
    const reader = await openClient();
    const writer = await connect(false);
    writer.hello();
    const startRss = rss();
    const sent = await pingUntilStalled(writer, reader);
    reader.write(ping(2));
    expect(await reader.reply(2, 2000)).toEqual({ type: "reply", id: 2, result: {} });
    expect(sent).toBeGreaterThan(10_000);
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
});

describe("connections", () => {
  test("of 300 clients, 256 are served and 44 get bye with busy", async () => {
    const logLines = logFrom();
    const all = await Promise.all(Array.from({ length: 300 }, () => connect()));
    await Promise.all(all.map((client) => client.waitFor((message) => message.type === "hello")));
    let closed = 0;
    await withTimeout(
      new Promise<void>((resolve) => {
        for (const client of all)
          void client.closed.then(() => {
            if (++closed === all.length - maxConnections) resolve();
          });
      }),
      5000,
      "the excess connections to close",
    );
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

    const refused = await connect();
    await refused.waitForClose();
    expect(refused.messages.at(-1)).toMatchObject({ type: "bye", reason: "busy" });
    served[0]!.destroy();
    await served[0]!.closed;
    served[1]!.write(ping(2));
    await served[1]!.reply(2);
    await stillServes();
  }, 60_000);
});

describe("stopping", () => {
  test("with 20 clients and one that does not read, SIGTERM says bye to the readers and exits", async () => {
    const dataDir = join(root, "stopping");
    const stopping = await startListening(dataDir);
    const path = join(dataDir, "server.sock");
    const readers = await Promise.all(
      Array.from({ length: 20 }, (_, i) => openClient(i + 1, path)),
    );
    const stalled = await connect(false, path);
    stalled.hello();
    await pingUntilStalled(stalled, readers[0]!);
    stopping.child.kill("SIGTERM");
    const { code } = await withTimeout(stopping.exited, 10_000, "the server to exit");
    expect(code).toBe(0);
    for (const reader of readers) {
      await reader.waitForClose();
      expect(reader.messages.at(-1)).toMatchObject({ type: "bye", reason: "stopping" });
    }
  }, 60_000);
});
