import { ConnectionPool } from "../connections.ts";
import { readServerId } from "../machine.ts";
import { memoryDatabase, setupConnection, setupHandlers } from "../test-connection.ts";
import type { PublicKeyAuthMethod } from "ssh2";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmodSync, linkSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { hubSockets, hubTakeLine, linksSocketName, maxHubTakeBytes } from "../hub/program.ts";
import { temporaryFolder } from "../test-support.ts";
import { BuiltInSsh } from "./built-in-ssh.ts";
import { publicKeyOf, type OwnLine } from "./key-lines.ts";
import { hostKey, privateFiles } from "./private-keys.ts";
import { desktopAttach, phoneAttach } from "./ssh-command.ts";
import { memorySsh, connectDevice, deviceKey, execute } from "./test-phones.ts";

let root: string;
let remove: () => Promise<void>;
let server: BuiltInSsh;
const log = vi.fn<(line: string) => void>();
const id = "ab".repeat(16);
const device = deviceKey();
const login = () => connectDevice(server, { privateKey: device.privateKey });
const grant = (kind: OwnLine["kind"]) => server.keys.change({ add: { kind, id, key: device.key } });
const make = (port = 0) => new BuiltInSsh({ dataDir: root, port, user: "sam", log });

beforeEach(async () => {
  log.mockClear();
  ({ path: root, remove } = await temporaryFolder());
  server = make();
});

afterEach(async () => {
  await server.stop();
  await remove();
});

async function exchange(
  client: Awaited<ReturnType<typeof login>>,
  command: string,
  input: string | Buffer = "",
) {
  const channel = await execute(client, command);
  const received: Buffer[] = [];
  channel.on("data", (data: Buffer) => received.push(data));
  const closed = once(channel, "close");
  channel.end(input);
  const [code] = await closed;
  expect(code).toBe(0);
  return Buffer.concat(received);
}

test("the private key is created exclusively once and grants store only public bytes", () => {
  const key = hostKey(root, privateFiles);
  const path = join(root, "ssh-host-ed25519");
  expect(() => privateFiles.create(path, "replacement")).toThrow();
  expect(hostKey(root, privateFiles).getPublicSSH()).toEqual(key.getPublicSSH());
  grant("phone");
  const saved = readFileSync(join(root, "ssh-grants.json"), "utf8");
  expect(JSON.parse(saved)).toEqual([{ kind: "phone", id, key: publicKeyOf(device.key) }]);
  expect(make().keys.read().own).toEqual([{ kind: "phone", id, key: device.key }]);
  expect(() => grant("link")).toThrow();
  expect(() => grant("pair")).toThrow();
});

test.each(["link", "hard link", "shared", "unreadable", "damaged"])(
  "refuses a %s host key without replacing it",
  async (kind) => {
    const key = join(root, "ssh-host-ed25519");
    const other = join(root, "original");
    const { privateKey } = deviceKey();
    writeFileSync(other, privateKey, { mode: 0o600 });
    if (kind === "link") symlinkSync(other, key);
    else if (kind === "hard link") linkSync(other, key);
    else
      writeFileSync(key, kind === "damaged" ? "damaged" : privateKey, {
        mode: kind === "shared" ? 0o644 : kind === "unreadable" ? 0o200 : 0o600,
      });
    await server.start();
    expect(server.endpoint).toBeUndefined();
    expect(server.publicKey).toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("host key"));
    expect(JSON.stringify(log.mock.calls)).not.toContain("PRIVATE KEY");
    if (kind === "unreadable") chmodSync(key, 0o600);
    expect(readFileSync(key, "utf8")).toBe(kind === "damaged" ? "damaged" : privateKey);
  },
);

test("concurrent startup publishes one endpoint and stop waits for its listener", async () => {
  const close = vi.fn(async () => {});
  const listener = vi.fn(async (port: number) => ({ port, close }));
  server = new BuiltInSsh({ dataDir: root, log, listener });
  const first = server.start();
  const second = server.start();
  expect(server.endpoint).toBeUndefined();
  const stop = server.stop();
  await Promise.all([first, second, stop]);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener.mock.calls[0]?.[0]).toBe(28223);
  expect(close).toHaveBeenCalledTimes(1);
  expect(server.endpoint).toBeUndefined();
});

test("an occupied port is never reported as ours", async () => {
  const other = createServer().listen(0, "127.0.0.1");
  try {
    await once(other, "listening");
    const address = other.address();
    if (!address || typeof address === "string") throw new Error("No port");
    server = make(address.port);
    await server.start();
    expect(server.endpoint).toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("already in use"));
  } finally {
    other.close();
  }
});

test("the pinned host key survives restart and stopping closes live clients", async () => {
  grant("phone");
  await server.start();
  expect(server.endpoint).toMatchObject({ host: "127.0.0.1", port: expect.any(Number) });
  const key = server.publicKey!;
  const client = await login();
  const closed = once(client, "close");
  await server.stop();
  await closed;
  expect(server.endpoint).toBeUndefined();
  server = make();
  await server.start();
  expect(server.publicKey).toEqual(key);
  await expect(
    connectDevice(server, { privateKey: device.privateKey, hostVerifier: () => false }),
  ).rejects.toThrow();
  (await login()).end();
});

describe.each(["loopback", "in memory"])("%s", (transport) => {
  let connect: ReturnType<typeof memorySsh>["connect"];
  const login = () => connect({ privateKey: device.privateKey });
  beforeEach(() => {
    if (transport === "loopback") connect = (options) => connectDevice(server, options);
    else ({ server, connect } = memorySsh(root));
  });
  test("only a signature by the admitted account key can finish authentication", async () => {
    await server.start();
    await expect(login()).rejects.toThrow();
    grant("phone");
    await expect(connect({ password: "wrong" })).rejects.toThrow();
    await expect(connect({ username: "someone", privateKey: device.privateKey })).rejects.toThrow();
    await expect(connect({ privateKey: deviceKey().privateKey })).rejects.toThrow();
    const key = device.parsed;
    const sign = vi.spyOn(key, "sign").mockReturnValue(Buffer.alloc(64));
    try {
      const method: PublicKeyAuthMethod = { type: "publickey", username: "sam", key };
      await expect(connect({ authHandler: [method] })).rejects.toThrow();
      expect(sign).toHaveBeenCalled();
    } finally {
      sign.mockRestore();
    }
    (await login()).end();
    const row = { kind: "phone", id, key: publicKeyOf(device.key) };
    const path = join(root, "ssh-grants.json");
    for (const rows of [
      [row, row],
      [row, { ...row, id: "1".repeat(32) }],
      [{ ...row, kind: "pair" }],
    ]) {
      writeFileSync(path, JSON.stringify(rows));
      await expect(login()).rejects.toThrow();
    }
  });

  test("only the exact attach commands work and a half-close drains binary output", async () => {
    grant("phone");
    const attached: string[] = [];
    server.attach = (stream, phone) => {
      attached.push(phone);
      stream.pipe(stream);
    };
    await server.start();
    const client = await login();
    for (const cmd of [
      "attach",
      phoneAttach + " ",
      desktopAttach + "\n",
      "hub-take",
      "link",
      "hub-mcp",
    ])
      await expect(execute(client, cmd)).rejects.toThrow();
    await expect(execute(client, phoneAttach, { pty: true })).rejects.toThrow();
    await expect(execute(client, phoneAttach, { env: { WHALESHARK_PHONE: id } })).rejects.toThrow();
    await expect(
      new Promise((resolve, reject) =>
        client.shell((error, stream) => (error ? reject(error) : resolve(stream))),
      ),
    ).rejects.toThrow();
    await expect(
      new Promise((resolve, reject) =>
        client.subsys("other", (error, stream) => (error ? reject(error) : resolve(stream))),
      ),
    ).rejects.toThrow();
    await expect(
      new Promise((resolve, reject) =>
        client.forwardOut("127.0.0.1", 1, "127.0.0.1", 2, (error, stream) =>
          error ? reject(error) : resolve(stream),
        ),
      ),
    ).rejects.toThrow();
    const input = randomBytes(3 * 1024 * 1024);
    const result = await exchange(client, phoneAttach, input);
    expect(result.equals(Buffer.concat([Buffer.from("WHALESHARK-ATTACH 1 ok\n"), input]))).toBe(
      true,
    );
    expect((await exchange(client, desktopAttach)).toString()).toBe("WHALESHARK-ATTACH 1 ok\n");
    expect(attached).toEqual([id, id]);
    client.end();
  });

  test("a hub member hands over only its own notices and uses just the four member handlers", async () => {
    grant("hub");
    await server.start();
    await expect(login()).rejects.toThrow();
    server.member = (line, key) => line === id && key === publicKeyOf(device.key);
    const client = await login();
    const take = vi
      .fn<NonNullable<BuiltInSsh["take"]>>()
      .mockResolvedValue({ state: "taken", addresses: [{ address: "192.0.2.1", port: 28222 }] });
    server.take = take;
    for (const line of ["{}", '{"notices":[],"member":"other"}', "{".padEnd(maxHubTakeBytes + 1)]) {
      expect((await exchange(client, "hub-take", line + "\n")).toString()).toBe(
        hubTakeLine("invalid"),
      );
    }
    expect(take).not.toHaveBeenCalled();
    expect((await exchange(client, "hub-take", '{"notices":[]}\n')).toString()).toBe(
      'WHALESHARK-HUB-AT 1 [{"address":"192.0.2.1","port":28222}]\n' + hubTakeLine("taken"),
    );
    expect(take).toHaveBeenCalledWith({ member: id, notices: [] });
    for (const cmd of ["link", "hub-take other", phoneAttach])
      await expect(execute(client, cmd)).rejects.toThrow();
    for (const [word, name] of hubSockets) {
      expect((await exchange(client, word!)).toString()).toBe(hubTakeLine("not-running"));
      server.doors.set(name, (line) => (stream) => stream.end(line));
      expect((await exchange(client, word!)).toString()).toBe(hubTakeLine("open") + id);
    }
    server.member = () => false;
    await expect(execute(client, "hub-take")).rejects.toThrow();
    const closed = once(client, "close");
    server.recheck();
    await closed;
  });

  test.each(["link", "hub"] as const)(
    "%s limits span connections and revocation closes both",
    async (kind) => {
      grant(kind);
      const limit = kind === "hub" ? 12 : 3;
      const word = kind === "hub" ? "hub-reach" : "link";
      const name = kind === "hub" ? hubSockets.get(word)! : linksSocketName;
      server.member = server.link = (line, key) => line === id && key === publicKeyOf(device.key);
      server.doors.set(name, () => (stream) => stream.pipe(stream));
      await server.start();
      const one = await login();
      const two = await login();
      if (kind === "link") await expect(execute(one, "hub-reach")).rejects.toThrow();
      const channels = await Promise.all(Array.from({ length: limit }, () => execute(one, word)));
      expect((await exchange(two, word)).toString()).toBe(hubTakeLine("busy"));
      const first = channels[0]!;
      const closed = once(first, "close");
      first.resume();
      first.end();
      await closed;
      expect((await exchange(two, word, "abc")).toString()).toBe(hubTakeLine("open") + "abc");
      const gone = Promise.all([once(one, "close"), once(two, "close")]);
      server.keys.change({ remove: (line) => line.id === id });
      await gone;
      await expect(login()).rejects.toThrow();
    },
  );
});

test("revocation stops attached commands before the SSH connection finishes closing", async () => {
  const memory = memorySsh(root);
  server = memory.server;
  grant("phone");
  const attach = vi.fn<NonNullable<BuiltInSsh["attach"]>>();
  server.attach = attach;
  await server.start();
  const client = await memory.connect({ privateKey: device.privateKey });
  const channel = await execute(client, phoneAttach);
  channel.resume();
  const [stream] = attach.mock.calls[0]!;
  expect(stream.destroyed).toBe(false);
  const closed = once(client, "close");
  server.keys.change({ remove: (line) => line.id === id });
  server.recheck();
  expect(stream.destroyed).toBe(true);
  await closed;
});

test("an attach that fails identification never receives a local hello", async () => {
  const memory = memorySsh(root);
  server = memory.server;
  grant("phone");
  await server.start();
  const handlers = setupHandlers();
  const pool = new ConnectionPool({
    app: { name: "test", version: "1" },
    log: () => {},
    handlers: { ...handlers, phoneConnected: () => undefined },
  });
  server.attach = (stream, phone) => pool.accept(stream, phone);
  const client = await memory.connect({ privateKey: device.privateKey });
  const stream = await execute(client, phoneAttach);
  const data: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => data.push(chunk));
  await once(stream, "close");
  expect(Buffer.concat(data).toString()).toBe("WHALESHARK-ATTACH 1 ok\n");
  expect(pool.served).toBe(0);
  client.end();
});

test("a disconnected client releases its open commands and a failed handler leaves SSH usable", async () => {
  const memory = memorySsh(root);
  server = memory.server;
  server.link = () => true;
  grant("link");
  await server.start();
  server.doors.set(linksSocketName, () => (stream) => stream.pipe(stream));
  const first = await memory.connect({ privateKey: device.privateKey });
  const open = await Promise.all(Array.from({ length: 3 }, () => execute(first, "link")));
  for (const channel of open) channel.resume();
  const closed = new Promise<void>((resolve) => first.once("close", () => resolve()));
  first.destroy();
  await closed;
  const next = await memory.connect({ privateKey: device.privateKey });
  server.doors.set(linksSocketName, () => () => {
    throw new Error("Failed handler");
  });
  const failed = await execute(next, "link");
  failed.resume();
  await once(failed, "close");
  server.doors.set(linksSocketName, () => (stream) => stream.pipe(stream));
  expect((await exchange(next, "link", "alive")).toString()).toBe(hubTakeLine("open") + "alive");
  next.end();
});

test("the hub and incoming links share admission, membership checks and removal with SSH", async () => {
  const memory = memorySsh(root);
  server = memory.server;
  await server.start();
  const db = memoryDatabase();
  const hub = readServerId(db);
  const computer = "11111111-0000-4000-8000-000000000000";
  const stops: (() => Promise<void>)[] = [];
  const handlers = setupHandlers({
    db,
    dataDir: root,
    home: root,
    phones: {
      home: root,
      builtInSsh: server,
      program: () => {
        throw new Error("No key command");
      },
    },
    onStop: (stop) => stops.push(stop),
  });
  const local = setupConnection({ handlers });
  local.hello();
  let next = 0;
  const call = async (method: string, params: object) => {
    local.request(++next, method, params);
    const reply = await local.reply(next);
    if (!("result" in reply)) throw new Error(JSON.stringify(reply));
    return reply.result;
  };
  const signIn = (key: ReturnType<typeof deviceKey>) =>
    memory.connect({ privateKey: key.privateKey });
  try {
    await call("computers.door", { door: { addresses: ["192.0.2.6"], port: 28222 } });
    await call("savedSettings.put", {
      settings: [{ name: "hub.computer", value: hub, stamp: { at: 1, count: 1, by: "test" } }],
    });
    const params = { computer, name: "Lamp", key: publicKeyOf(device.key) };
    expect(await call("hub.admit", params)).toMatchObject({
      state: "admitted",
      user: "sam",
      addresses: [{ address: "192.0.2.6", port: 28222 }],
    });
    const member = await signIn(device);
    const gone = once(member, "close");
    const report = { on: true, applied: 0, elsewhere: [], description: null };
    const response = await exchange(
      member,
      "hub-take",
      JSON.stringify({ notices: [], devices: report }) + "\n",
    );
    expect(response.toString()).toContain("WHALESHARK-HUB-DEVICES 1 ");
    expect(response.toString()).toContain(hubTakeLine("taken"));
    const reach = await execute(member, "hub-reach");
    const opened = once(reach, "data");
    reach.write('{"reach":1}\n');
    expect((await opened)[0].toString()).toBe(hubTakeLine("open"));
    const replaced = deviceKey();
    db.prepare("UPDATE hub_members SET key = ? WHERE computer = ?").run(
      publicKeyOf(replaced.key),
      computer,
    );
    await expect(execute(member, "hub-take")).rejects.toThrow();
    await expect(signIn(device)).rejects.toThrow();
    await call("hub.remove", { computer, name: "Lamp" });
    await gone;
    await call("computerLinks.switch", { hub, takes: true });
    expect(await call("computerLinks.admit", { ...params, hub })).toMatchObject({
      state: "admitted",
      user: "sam",
    });
    const incoming = await signIn(device);
    const link = await execute(incoming, "link");
    expect((await once(link, "data"))[0].toString()).toBe(hubTakeLine("open"));
    const ended = once(incoming, "close");
    await call("computerLinks.switch", { hub, takes: false });
    await ended;
    await expect(signIn(device)).rejects.toThrow();
    expect(server.keys.read().own).toEqual([]);
  } finally {
    local.connection.closed();
    await server.stop();
    await Promise.all(stops.map((stop) => stop()));
    db.close();
  }
});
