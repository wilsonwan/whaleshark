import { createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { duplexPair, PassThrough } from "node:stream";
import type { Socket } from "node:net";
import { afterEach, expect, onTestFinished, test, vi } from "vite-plus/test";
import { connectLocalServer, listenWindows, localSystem } from "./local-server.ts";
import { recordIdentity } from "./system.ts";
import { standIn } from "./test-system.ts";

const links = vi.hoisted(() => new Set<string>());
vi.mock("node:fs", async (load) => {
  const fs = await load<typeof import("node:fs")>();
  return {
    ...fs,
    lstatSync(path: string, options: { bigint: true }) {
      if (links.has(path)) return { isFile: () => false, isSymbolicLink: () => true };
      return fs.lstatSync(path, options);
    },
  };
});

function linkRecord(file: string, link: string, platform: NodeJS.Platform, create = symlinkSync) {
  try {
    create(file, link);
  } catch (error) {
    if (platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    links.add(link);
    onTestFinished(() => {
      links.delete(link);
    });
  }
}

const folder = "C:\\" + "a long path\\".repeat(12) + "data";
const path = win32.join(folder, "server.pipe.json");
const pipe = "\\\\.\\pipe\\whaleshark-server-" + "a".repeat(32);
const token = "ef".repeat(32);
const record = { version: 1, pipe, token };

afterEach(() => {
  vi.useRealTimers();
});

test("a long folder gets a fresh pipe and token after a crash and the same client finds it", async () => {
  const { system, listeners, records } = standIn();
  const start = () =>
    listenWindows(folder, system, (socket) => {
      socket.on("data", (chunk: Buffer) => socket.write(chunk));
    });
  const first = await start();
  const original = JSON.parse(system.files.read(path).text);
  expect(original).toEqual({
    version: 1,
    pipe: expect.stringMatching(/^\\\\\.\\pipe\\whaleshark-server-[a-f0-9]{32}$/),
    token: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  const send = async () => {
    const socket = await connectLocalServer(folder, system);
    const bytes = Buffer.from([0, 1, 2, 255]);
    socket.write(bytes);
    expect((await once(socket, "data"))[0]).toEqual(bytes);
    socket.destroy();
  };
  await send();
  listeners.clear();
  await expect(connectLocalServer(folder, system)).rejects.toMatchObject({ code: "ECONNREFUSED" });
  const second = await start();
  const current = JSON.parse(system.files.read(path).text);
  expect(current.pipe).not.toBe(original.pipe);
  expect(current.token).not.toBe(original.token);
  expect(first.isOurs()).toBe(false);
  first.close();
  await send();
  second.close();
  expect(records.size).toBe(0);
  expect(listeners.size).toBe(0);
});

function proof(role: string, key: string, client: Buffer, server: Buffer) {
  return createHmac("sha256", Buffer.from(key, "hex"))
    .update(Buffer.concat([Buffer.from(role), client, server]))
    .digest();
}

test("fragmented nonces and a final proof joined to a greeting leave the greeting intact", async () => {
  const { system } = standIn();
  const received = new PassThrough();
  const listener = await listenWindows(folder, system, (socket) => socket.pipe(received));
  const saved = JSON.parse(system.files.read(path).text);
  const socket = system.connect(saved.pipe);
  const nonce = Buffer.alloc(32, 23);
  socket.write(nonce.subarray(0, 3));
  await new Promise<void>((resolve) => setImmediate(resolve));
  socket.write(nonce.subarray(3));
  const [response] = await once(socket, "data");
  const server = response.subarray(0, 32);
  expect(response.subarray(32)).toEqual(proof("server", saved.token, nonce, server));
  const answer = proof("client", saved.token, nonce, server);
  socket.write(answer.subarray(0, 15));
  const greeting = Buffer.from("WHALESHARK-PHONE 1 " + "0".repeat(32) + "\n");
  socket.write(Buffer.concat([answer.subarray(15), greeting]));
  expect((await once(received, "data"))[0]).toEqual(greeting);
  socket.destroy();
  listener.close();
});

test.each([true, false])(
  "the client verifies a split server proof before relaying bytes (valid=%s)",
  async (valid) => {
    const { system } = standIn();
    system.files.write(path, JSON.stringify(record));
    const reply = new PassThrough();
    await system.listen(pipe, (socket) =>
      socket.once("data", (client: Buffer) => {
        const nonce = Buffer.alloc(32, 5);
        const mac = proof("server", valid ? token : "ab".repeat(32), client, nonce);
        socket.write(nonce);
        setImmediate(() => socket.write(Buffer.concat([mac, Buffer.from("hello")])));
        socket.once("data", (answer: Buffer) => {
          expect(answer).toEqual(proof("client", token, client, nonce));
          reply.write(answer);
        });
      }),
    );
    const opening = connectLocalServer(folder, system);
    if (!valid) {
      await expect(opening).rejects.toMatchObject({ code: "EACCES" });
      return;
    }
    const socket = await opening;
    expect((await once(socket, "data"))[0].toString()).toBe("hello");
    await once(reply, "data");
    socket.destroy();
  },
);

test("a bad client proof is closed without admission", async () => {
  const { system, listeners } = standIn();
  const accept = vi.fn();
  const listener = await listenWindows(folder, system, accept);
  const [client, server] = duplexPair();
  [...listeners.values()][0](server as Socket);
  client.write(Buffer.alloc(32));
  await once(client, "data");
  client.write(Buffer.alloc(32));
  await once(server, "close");
  expect(accept).not.toHaveBeenCalled();
  listener.close();
});

test("pending handshakes are capped, expire and are cancelled on shutdown", async () => {
  vi.useFakeTimers();
  const { system, listeners } = standIn();
  const accept = vi.fn();
  const listener = await listenWindows(folder, system, accept);
  const admit = [...listeners.values()][0];
  const sockets = Array.from({ length: 65 }, () => duplexPair()[0] as Socket);
  for (const socket of sockets) admit(socket);
  expect(sockets.filter((s) => s.destroyed)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect(sockets.every((s) => s.destroyed)).toBe(true);
  const pending = duplexPair()[0] as Socket;
  admit(pending);
  expect(pending.destroyed).toBe(false);
  listener.close();
  expect(pending.destroyed).toBe(true);
  expect(accept).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test.each([50, 5000])("the client waits at most %i ms for proof", async (ms) => {
  vi.useFakeTimers();
  const { system } = standIn();
  system.files.write(path, JSON.stringify(record));
  await system.listen(pipe, () => {});
  const opening = connectLocalServer(folder, system, { timeoutMs: ms === 50 ? ms : 10000 });
  const failed = expect(opening).rejects.toMatchObject({ code: "ETIMEDOUT" });
  await vi.advanceTimersByTimeAsync(ms);
  await failed;
  expect(vi.getTimerCount()).toBe(0);
});

test.each([
  "oops",
  "null",
  JSON.stringify(record).padEnd(513),
  JSON.stringify({ ...record, version: 2 }),
  JSON.stringify({ ...record, extra: 1 }),
  JSON.stringify({ ...record, token: token.toUpperCase() }),
  JSON.stringify({ ...record, token: token.slice(1) }),
  JSON.stringify({ ...record, pipe: pipe + "a" }),
  JSON.stringify({ ...record, pipe: pipe.replace(".", "remote") }),
  JSON.stringify({ ...record, pipe: pipe.replace("server", "lock") }),
  JSON.stringify({ ...record, pipe: "C:\\other" }),
  JSON.stringify(record).replace("{", '{"version":1,'),
])("invalid discovery is never dialled or overwritten (%#)", async (text) => {
  const { system, listeners, records } = standIn();
  system.files.write(path, text);
  const dial = vi.spyOn(system, "connect");
  await expect(connectLocalServer(folder, system)).rejects.toMatchObject({ code: "EINVAL" });
  await expect(listenWindows(folder, system, vi.fn())).rejects.toMatchObject({ code: "EINVAL" });
  expect(dial).not.toHaveBeenCalled();
  expect(listeners.size).toBe(0);
  expect(records.size).toBe(1);
  expect(system.files.read(path).text).toBe(text);
});

test("a rename that inherits the previous record's creation time keeps the file identity", () => {
  const dir = mkdtempSync(join(tmpdir(), "records-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const temp = join(dir, "record.tmp");
  const published = join(dir, "server.pipe.json");
  const files = localSystem("win32").files;
  const id = files.write(temp, JSON.stringify(record));
  const previousBirthtime = statSync(temp, { bigint: true }).birthtimeNs - 1_000_000_000n;
  files.rename(temp, published);
  const stat = statSync(published, { bigint: true });
  stat.birthtimeNs = previousBirthtime;
  expect(recordIdentity(stat)).toBe(id);
});

test("the reader rejects a link even when the runner cannot create it", () => {
  const denied = () => {
    throw Object.assign(new Error("Cannot create link"), { code: "EPERM" });
  };
  const link = win32.join(folder, "link");
  linkRecord(path, link, "win32", denied);
  expect(() => localSystem("win32").files.read(link)).toThrow(/EINVAL/);
  expect(() => linkRecord(path, link, "linux", denied)).toThrow(/Cannot create link/);
});

test("the file reader refuses directories, links and records over 512 bytes", () => {
  const real = mkdtempSync(join(tmpdir(), "records-"));
  onTestFinished(() => rmSync(real, { recursive: true, force: true }));
  const file = join(real, "file");
  const link = join(real, "link");
  const files = localSystem("win32").files;
  const id = files.write(file, JSON.stringify(record));
  expect(files.read(file)).toEqual({ id, text: JSON.stringify(record) });
  linkRecord(file, link, process.platform);
  for (const item of [real, link]) expect(() => files.read(item)).toThrow(/EINVAL/);
  writeFileSync(file, JSON.stringify(record).padEnd(513));
  expect(() => files.read(file)).toThrow(/EINVAL/);
});

test.each(["linux", "darwin"] as const)(
  "%s uses only the real Unix socket with no greeting",
  async (platform) => {
    const { system } = standIn(platform);
    system.realpath = () => "/actual";
    const read = vi.spyOn(system.files, "read");
    const bytes: Buffer[] = [];
    await system.listen("/actual/server.sock", (socket) =>
      socket.on("data", (chunk: Buffer) => bytes.push(chunk)),
    );
    const socket = await connectLocalServer("/alias", system);
    socket.write("plain");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(Buffer.concat(bytes).toString()).toBe("plain");
    expect(read).not.toHaveBeenCalled();
    socket.destroy();
  },
);

test.each(["retry", "busy", "changed"])(
  "a sharing error during publication is bounded and preserves other records (%s)",
  async (outcome) => {
    vi.useFakeTimers();
    const { system, records, listeners } = standIn();
    const old = system.files.write(path, JSON.stringify(record));
    const rename = system.files.rename.bind(system.files);
    const replacement = JSON.stringify({ ...record, token: "b".repeat(64) });
    let attempts = 0;
    system.files.rename = (from, to) => {
      attempts++;
      expect(win32.dirname(from)).toBe(folder);
      expect(JSON.parse(system.files.read(from).text)).toMatchObject({ version: 1 });
      if (outcome === "changed") records.set(path, { id: old, text: replacement });
      if (outcome === "retry" && attempts === 3) return rename(from, to);
      throw Object.assign(new Error("busy"), { code: "EBUSY" });
    };
    const starting = listenWindows(folder, system, vi.fn());
    if (outcome === "retry") {
      await vi.advanceTimersByTimeAsync(300);
      const listener = await starting;
      expect(attempts).toBe(3);
      expect(listener.isOurs()).toBe(true);
      listener.close();
      expect(records.size).toBe(0);
    } else {
      const failed = expect(starting).rejects.toMatchObject({
        code: outcome === "busy" ? "EBUSY" : "EINVAL",
      });
      await vi.advanceTimersByTimeAsync(300);
      await failed;
      expect(attempts).toBe(outcome === "busy" ? 5 : 1);
      expect(records.size).toBe(1);
      expect(system.files.read(path).text).toBe(
        outcome === "busy" ? JSON.stringify(record) : replacement,
      );
    }
    expect(listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("a remote folder or a local alias for one is rejected before reading discovery", async () => {
  const { system } = standIn();
  const remote = "\\\\host\\share\\folder";
  const read = vi.spyOn(system.files, "read");
  system.realpath = () => remote;
  for (const location of [folder, remote])
    await expect(connectLocalServer(location, system)).rejects.toMatchObject({ code: "EINVAL" });
  expect(read).not.toHaveBeenCalled();
});

test.each(["linux", "darwin"] as const)(
  "%s checks the UTF-8 length of the resolved socket before dialing",
  async (platform) => {
    const { system } = standIn(platform);
    const connect = vi.spyOn(system, "connect");
    system.realpath = () => "/" + "é".repeat(48);
    await expect(connectLocalServer("/alias", system)).rejects.toMatchObject({
      code: "ENAMETOOLONG",
    });
    expect(connect).not.toHaveBeenCalled();
    system.realpath = () => "/" + "é".repeat(47);
    await expect(connectLocalServer("/alias", system)).rejects.toMatchObject({
      code: "ECONNREFUSED",
    });
    expect(Buffer.byteLength(connect.mock.calls[0][0])).toBe(107);
  },
);

test("a connection error keeps the short code and drops the private address", async () => {
  const { system } = standIn();
  system.files.write(path, JSON.stringify(record));
  system.connect = (name) => {
    const socket = duplexPair()[0] as Socket;
    queueMicrotask(() => socket.destroy(Object.assign(new Error(name), { code: "EACCES" })));
    return socket;
  };
  await expect(connectLocalServer(folder, system)).rejects.toMatchObject({
    code: "EACCES",
    message: expect.not.stringContaining(pipe),
  });
});
