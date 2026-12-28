import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { inflateSync } from "node:zlib";
import {
  agentDesktopsFeature,
  desktopControlFeature,
  desktopPasteFeature,
  desktopVideoFeature,
  DevicePictures,
  encodeDataFrame,
  encodeDesktopInput,
  encodeDeviceAnswer,
  encodeDeviceInput,
  type DeviceList,
} from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { Directory } from "../directory.ts";
import { setupConnection, setupHandlers } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { readExactly } from "./adb.ts";
import { DesktopDriver } from "./desktop-driver.ts";
import { findEncoder } from "./desktop-host.ts";
import { DesktopView } from "./desktop-view.ts";
import { DesktopInstall } from "./desktop-install.ts";
import { desktopPhoto } from "./rfb.ts";
import { Devices } from "./devices.ts";
import { PictureLine } from "./picture-line.ts";
import { createDeviceHandlers } from "./handlers.ts";
import { FakePlatform, noBuilds, pixel, roomy } from "./test-platform.ts";

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-desk-"));
  const socket = join(dataDir, "rfb");
  const clock = new TestClock();
  const directory = new Directory();
  const session = (id: string, title = "Session", archivedAt: number | null = null) =>
    directory.put({
      kind: "session",
      id,
      data: {
        agent: "fake",
        project: "project",
        title,
        created: 1,
        lastActivity: 1,
        state: "idle",
        unread: false,
        request: null,
        archivedAt,
        parent: null,
        limitWait: null,
      },
    });
  for (const id of ["one", "two", "three", "four"]) session(id);
  const state: { problem: DeviceList["desktopSetup"]; free: number } = {
    problem: undefined,
    free: 1e9,
  };
  const close = vi.fn(async () => {});
  const keepClipboard = vi.fn();
  const launch = vi.fn(async () => ({ socket, env: {}, close, keepClipboard }));
  const devices = new Devices({
    ...roomy(),
    memory: () => ({ total: 1e9, free: state.free }),
    clock,
    platform: new FakePlatform(),
    log: () => {},
    isWorking: () => true,
    desktops: { dataDir, launch, directory, setup: () => state.problem },
  });
  onTestFinished(async () => {
    await devices.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const handlers = { ...setupHandlers(), ...createDeviceHandlers(devices, noBuilds) };
  function connect(modern = true, control = false, video = false) {
    const client = setupConnection({ handlers });
    client.hello([
      ...(modern ? [agentDesktopsFeature] : []),
      ...(control ? [desktopControlFeature] : []),
      ...(modern ? [desktopPasteFeature] : []),
      ...(video ? [desktopVideoFeature] : []),
    ]);
    let id = 0;
    const call = async (method: string, params: unknown = {}) => {
      client.request(++id, method, params);
      await new Promise((resolve) => setImmediate(resolve));
      return client.sent.find((m) => m.type === "reply" && m.id === id);
    };
    const events = () => client.sent.filter((m) => m.type === "event");
    const send = (bytes: Uint8Array) => client.connection.receive(encodeDataFrame(1, bytes));
    return { ...client, call, events, send };
  }
  return {
    directory,
    keepClipboard,
    session,
    devices,
    service: devices.desktops!,
    clock,
    launch,
    close,
    connect,
    state,
    socket,
  };
}

test.skipIf(process.platform !== "linux")(
  "only a connection with desktops gets their setup, rows, events and controls",
  async () => {
    const { connect, state, service, launch, close, session } = setup();
    const old = connect(false),
      modern = connect();
    state.problem = { missing: ["openbox"] };
    const list = { tools: "ready", devices: [pixel] };
    expect(await old.call("devices.list", { watch: true })).toMatchObject({ result: list });
    expect(await modern.call("devices.list", { watch: true })).toMatchObject({
      result: { desktopSetup: state.problem },
    });
    expect(await modern.call("devices.start", { session: "one" })).toMatchObject({
      error: { message: expect.stringContaining("openbox") },
    });
    state.problem = { missing: ["ffmpeg"], forVideo: true };
    expect(await modern.call("devices.list")).toMatchObject({
      result: { ...list, desktopSetup: state.problem },
    });
    await service.stop(await service.start("two"));
    launch.mockClear();
    close.mockClear();
    state.problem = undefined;
    expect(await modern.call("devices.list")).toMatchObject({ result: list });
    expect(modern.events().at(-1)).toEqual({ type: "event", name: "devices.changed", data: list });
    expect(await old.call("devices.start", { session: "one" })).toHaveProperty("error");
    const started = await modern.call("devices.start", { session: "one" });
    const device = service.rows()[0]!.id;
    expect(started).toMatchObject({ result: { device } });
    expect(await modern.call("devices.start", { device })).toMatchObject({ result: { device } });
    expect(launch).toHaveBeenCalledTimes(1);
    const row = {
      id: device,
      name: "Session",
      session: "one",
      kind: "desktop",
      platform: "linux",
      state: "ready",
    };
    expect(modern.events().at(-1)).toMatchObject({ data: { devices: [row, pixel] } });
    session("one", "Renamed");
    expect(modern.events().at(-1)).toMatchObject({
      data: { devices: [{ ...row, name: "Renamed" }, pixel] },
    });
    expect(await old.call("devices.list")).toMatchObject({ result: list });
    for (const method of ["start", "stop", "giveBack", "attach"])
      expect(
        await old.call("devices." + method, { device, quality: "still", transfer: 1 }),
      ).toHaveProperty("error");
    for (const method of ["create", "delete", "change"])
      expect(
        await modern.call("devices." + method, {
          device,
          settings: { size: "phone", version: "17" },
        }),
      ).toMatchObject({ error: { message: expect.stringContaining("desktop") } });
    expect(
      await modern.call("devices.create", {
        kind: "desktop",
        settings: { size: "phone", version: "17" },
      }),
    ).toMatchObject({ error: { message: expect.stringContaining("devices.start") } });
    expect(await modern.call("devices.openBuild", { device, build: "one" })).toMatchObject({
      error: { message: expect.stringContaining("desktop") },
    });
    expect(old.events()).toEqual([]);
    expect(await modern.call("devices.stop", { device })).toMatchObject({ result: {} });
    expect(close).toHaveBeenCalledOnce();
    expect(modern.events().at(-1)).toMatchObject({ data: list });
  },
);

test("concurrent starts share a display, with memory, session, idle and shutdown limits", async () => {
  const { service, launch, close, clock, state, session, directory } = setup();
  state.free = 10;
  await expect(service.start("one")).rejects.toThrow(/memory/);
  state.free = 1e9;
  directory.forgetSessions(["one"]);
  await expect(service.start("one")).rejects.toThrow(/open session/);
  session("one", "Work");
  const [id, again] = await Promise.all([service.start("one"), service.start("one")]);
  expect(id).toBe(again);
  expect(launch).toHaveBeenCalledOnce();
  const watcher = service.watch(id!);
  await service.start("two");
  await service.start("three");
  await expect(service.start("four")).rejects.toThrow(/Three/);
  session("two", "Work", 1);
  await delay(0);
  expect(close).toHaveBeenCalledOnce();
  await expect(service.start("two")).rejects.toThrow(/open session/);
  clock.advance(30 * 60000);

  await delay(0);
  expect(close).toHaveBeenCalledTimes(2);
  expect(service.rows()).toHaveLength(1);
  watcher.leave();
  clock.advance(30 * 60000 - 1);
  expect(service.rows()).toHaveLength(1);
  clock.advance(1);
  expect(service.rows()).toHaveLength(0);
  await service.start("three");
  directory.forgetSessions(["three"]);
  expect(service.rows()).toHaveLength(0);
  await service.start("four");
  await service.close();
  expect(close).toHaveBeenCalledTimes(5);
});

test("a watched desktop says that it is empty once no window was open for a while", async () => {
  const { service, launch, clock, connect, close, keepClipboard, socket } = setup();
  let tell: (areOpen: boolean | undefined) => void = () => {};
  const unwatch = vi.fn();
  const watchWindows = vi.fn((changed: typeof tell) => {
    tell = changed;
    return unwatch;
  });
  launch.mockResolvedValue({ socket, env: {}, close, keepClipboard, watchWindows } as never);
  const client = connect();
  await client.call("devices.list", { watch: true });
  const id = await service.start("one");
  const isEmpty = () => {
    const { devices } = client.events().at(-1)!.data as DeviceList;
    const shown = devices.find((device) => device.id === id)!.isEmpty;
    expect(service.rows()[0]!.isEmpty).toBe(shown);
    return shown;
  };
  await service.run("one", "tap", new AbortController().signal, async () => {});
  expect(watchWindows).not.toHaveBeenCalled();

  const first = service.watch(id);
  const second = service.watch(id);
  expect(watchWindows).toHaveBeenCalledOnce();
  tell(false);
  clock.advance(1_499);
  expect(isEmpty()).toBeUndefined();
  clock.advance(1);
  expect(isEmpty()).toBe(true);
  tell(true);
  expect(isEmpty()).toBeUndefined();

  tell(false);
  clock.advance(1_000);
  tell(true);
  tell(false);
  clock.advance(1_000);
  expect(isEmpty()).toBeUndefined();
  clock.advance(500);
  expect(isEmpty()).toBe(true);

  tell(undefined);
  expect(isEmpty()).toBeUndefined();
  clock.advance(60_000);
  expect(isEmpty()).toBeUndefined();

  tell(false);
  clock.advance(1_500);
  first.leave();
  expect(unwatch).not.toHaveBeenCalled();
  expect(isEmpty()).toBe(true);
  second.leave();
  expect(unwatch).toHaveBeenCalledOnce();
  expect(isEmpty()).toBeUndefined();
  service.watch(id).leave();
  expect(watchWindows).toHaveBeenCalledTimes(2);
});

test("agent work starts its session desktop and keeps it until the last use ends", async () => {
  const { service, clock, close, socket } = setup();
  await service.run("one", "tap", new AbortController().signal, async (desktop) => {
    expect(desktop.socket).toBe(socket);
    clock.advance(31 * 60000);
    expect(service.rows()).toMatchObject([{ session: "one", use: { session: "one" } }]);
  });
  clock.advance(30 * 60000);
  await delay(0);
  expect(close).toHaveBeenCalledOnce();
});

function buttonsExtension() {
  const extension = Buffer.alloc(16);
  extension[3] = 1;
  extension.writeInt32BE(-316, 12);
  return extension;
}

async function handshake(socket: Socket, size = [0, 2, 0, 1]) {
  socket.write("RFB 003.008\n");
  expect((await readExactly(socket, 12)).toString()).toBe("RFB 003.008\n");
  socket.write(Buffer.of(1, 1));
  expect((await readExactly(socket, 1))[0]).toBe(1);
  socket.write(Buffer.alloc(4));
  expect((await readExactly(socket, 1))[0]).toBe(1);
  const header = Buffer.alloc(24);
  header.set(size);
  socket.write(header);
  const formats = await readExactly(socket, 40);
  expect(formats[20]).toBe(2);
  expect(formats.readInt32BE(36)).toBe(-316);
}

test.skipIf(process.platform !== "linux")(
  "an agent picture waits for a full frame after a resize and closes its RFB connection",
  async () => {
    const { socket } = setup();
    const server = createServer();
    onTestFinished(() => {
      server.close();
    });
    server.listen(socket);
    await once(server, "listening");
    const connected = once(server, "connection");
    const photo = desktopPhoto(socket, new AbortController().signal);
    const peer = (await connected)[0] as Socket;
    onTestFinished(() => {
      peer.destroy();
    });
    await handshake(peer);
    await readExactly(peer, 10);
    const size = [15, 0, 8, 112];
    peer.write(Buffer.of(0, 0, 0, 1, 0, 0, 0, 0, ...size, 255, 255, 255, 33));
    expect(await readExactly(peer, 10)).toEqual(Buffer.of(3, 0, 0, 0, 0, 0, ...size));
    peer.write(buttonsExtension());
    peer.write(Buffer.of(0, 0, 0, 1, 14, 255, 8, 111, 0, 1, 0, 1, 0, 0, 0, 0, 7, 8, 9, 255));
    const picture = await photo;
    expect([picture.width, picture.height]).toEqual([3840, 2160]);
    expect([...picture.pixels.subarray(-4)]).toEqual([7, 8, 9, 0]);
    peer.resume();
    await vi.waitFor(() => expect(peer.readableEnded).toBe(true));
  },
);

function mockDriver() {
  const install = vi.spyOn(DesktopInstall.prototype, "program").mockResolvedValue("installed");
  const ready = vi.spyOn(DesktopDriver.prototype, "ready").mockResolvedValue();
  onTestFinished(() => {
    install.mockRestore();
    ready.mockRestore();
  });
}

test("a queued click keeps the picture it was based on across a takeover", async () => {
  const { service, devices } = setup();
  mockDriver();
  const device = await service.start("one");
  const signal = new AbortController().signal;
  const ask = async () => false;
  const look = () => service.drive("one", "look", signal, ask, async () => "picture");
  const send = vi.fn(async () => "sent");
  await look();
  devices.uses.take(device, "one");
  const click = service.drive("one", "tap", signal, ask, send);
  await delay(0);
  devices.uses.touched(device);
  const typing = service.drive("one", "type", signal, ask, send);
  await delay(0);
  expect(send).not.toHaveBeenCalled();
  await look();
  devices.uses.giveBack(device);
  const results = await Promise.allSettled([click, typing]);
  expect(send).not.toHaveBeenCalled();
  for (const result of results)
    expect(result).toMatchObject({
      status: "rejected",
      reason: { message: expect.stringContaining("desktop_look") },
    });
  expect(await service.drive("one", "tap", signal, ask, send)).toBe("sent");
});

test.skipIf(process.platform !== "linux").each(["still", "low", "high"])(
  "RFB in %s waits for confirmation, skips unchanged pixels and lets go on detach",
  async (quality) => {
    const { service, socket, connect, clock, keepClipboard } = setup();
    const server = createServer();
    onTestFinished(() => {
      server.close();
    });
    server.listen(socket);
    await once(server, "listening");
    const device = await service.start("one");
    expect(
      await new Promise<number>((resolve, reject) =>
        server.getConnections((error, count) => (error ? reject(error) : resolve(count))),
      ),
    ).toBe(0);
    const connected = once(server, "connection");
    const client = connect();
    expect(await client.call("devices.attach", { device, transfer: 1, quality })).toMatchObject({
      result: {},
    });
    const peer = (await connected)[0] as Socket;
    onTestFinished(() => {
      peer.destroy();
    });
    const frame = (value: number, padding = 0) =>
      peer.write(
        Buffer.of(0, 0, 0, 1, 0, 0, 0, 0, 0, 2, 0, 1, 0, 0, 0, 0, value, 0, 0, padding, 0, 0, 0, 0),
      );
    let confirmed = 0;
    const confirm = () =>
      client.send(
        encodeDeviceAnswer({
          type: "confirm",
          received: client.data.reduce((n, b) => n + b.bytes.length, confirmed),
        }),
      );
    if (quality === "high") {
      await handshake(peer, [15, 0, 8, 112]);
      expect(await readExactly(peer, 10)).toEqual(Buffer.of(3, 0, 0, 0, 0, 0, 15, 0, 8, 112));
      frame(7);
      await vi.waitFor(() => expect(client.data.length).toBeGreaterThan(1));
      const pictures = new DevicePictures();
      expect(pictures.receive(client.data[0]!.bytes)).toEqual({ width: 3840, height: 2160 });
      let read = 1;
      await vi.waitFor(() => {
        const batch = client.data.slice(read);
        read += batch.length;
        const last = batch.map((data) => pictures.receive(data.bytes)).at(-1);
        confirm();
        expect(last).toMatchObject({ isImage: true });
      });
      await readExactly(peer, 10);
      confirmed = client.data.reduce((n, b) => n + b.bytes.length, 0);
      client.data.length = 0;
      peer.write(Buffer.of(0, 0, 0, 1, 0, 0, 0, 0, 0, 2, 0, 1, 255, 255, 255, 33));
    } else await handshake(peer);
    expect((await readExactly(peer, 10))[1]).toBe(0);
    const start = performance.now();
    frame(1);
    await vi.waitFor(() => expect(client.data).toHaveLength(2));
    await delay(220);
    expect(peer.readableLength).toBe(0);
    confirm();
    expect((await readExactly(peer, 10))[1]).toBe(1);
    frame(1, 255);
    await vi.waitFor(() => expect(peer.readableLength).toBe(10));
    expect((await readExactly(peer, 10))[1]).toBe(1);
    expect(client.data).toHaveLength(2);
    const next = performance.now();
    frame(9);
    await vi.waitFor(() => expect(client.data).toHaveLength(3));
    frame(10);
    frame(11);
    frame(12);
    await delay(30);
    expect(client.data).toHaveLength(3);
    confirm();
    await vi.waitFor(() => expect(client.data).toHaveLength(4));
    const pictures = new DevicePictures();
    const last = client.data.map((b) => pictures.receive(b.bytes)).at(-1);
    if (!last || !("bytes" in last)) throw new Error("Missing picture");
    expect(last).toMatchObject({ isFull: true, isImage: true });
    const png = Buffer.from(last.bytes);
    expect(inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)))[1]).toBe(12);
    confirm();
    await readExactly(peer, 10);
    expect(performance.now() - next).toBeGreaterThan(quality === "low" ? 190 : 60);
    expect(performance.now() - start).toBeGreaterThan(220);
    if (quality === "still") await clipboard(peer, client.send);
    if (quality === "low") {
      peer.write(Buffer.of(0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 255, 255, 255, 33));
      expect([...(await readExactly(peer, 10))]).toEqual([3, 0, 0, 0, 0, 0, 0, 1, 0, 1]);
      peer.write(Buffer.of(0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 12, 0, 0, 0));
      await vi.waitFor(() => expect(client.data).toHaveLength(6));
      expect(pictures.receive(client.data[4]!.bytes)).toEqual({ width: 1, height: 1 });
    }
    const edge = quality === "low" ? 0 : 1;
    client.send(encodeDeviceInput({ type: "touch", phase: "move", finger: 0, x: 0, y: 0 }));
    client.send(encodeDeviceInput({ type: "rotate" }));
    client.send(encodeDeviceInput({ type: "key", key: "home" }));
    client.send(encodeDeviceInput({ type: "touch", phase: "down", finger: 0, x: 1, y: 0 }));
    client.send(encodeDeviceInput({ type: "touch", phase: "up", finger: 0, x: 1, y: 0 }));
    client.send(encodeDeviceInput({ type: "scroll", x: 0, y: 0, right: 0, down: -1 }));
    client.send(encodeDesktopInput({ type: "pointer", buttons: 4, x: 1, y: 1 }));
    client.send(encodeDesktopInput({ type: "keysym", keysym: 0xffe1, down: true }));
    const pointer = (buttons: number, x: number) => Buffer.of(5, buttons, 0, x, 0, 0);
    expect(await readExactly(peer, 38)).toEqual(
      Buffer.concat([
        pointer(1, edge),
        pointer(0, edge),
        pointer(8, 0),
        pointer(0, 0),
        pointer(4, edge),
        Buffer.of(4, 1, 0, 0, 0, 0, 255, 225),
      ]),
    );
    mockDriver();
    const signal = new AbortController().signal;
    const ask = async () => false;
    expect(await service.drive("one", "look", signal, ask, async () => "visible")).toBe("visible");
    const work = vi.fn(async () => true);
    const result = service.drive("one", "tap", signal, ask, work);
    await delay(0);
    clock.advance(quality === "high" ? 5000 : 31000);
    await delay(0);
    expect(work).not.toHaveBeenCalled();
    if (quality === "high") {
      client.send(encodeDesktopInput({ type: "keysym", keysym: 0xffe1, down: false }));
      client.send(encodeDesktopInput({ type: "pointer", buttons: 0, x: 1, y: 1 }));
      await readExactly(peer, 14);
      clock.advance(29999);
      await delay(0);
      expect(work).not.toHaveBeenCalled();
      clock.advance(1001);
      await expect(result).rejects.toThrow("desktop_look");
      expect(work).not.toHaveBeenCalled();
      await client.call("devices.detach", { transfer: 1 });
      return;
    }
    await client.call("devices.giveBack", { device });
    expect(work).not.toHaveBeenCalled();
    await client.call("devices.detach", { transfer: 1 });
    clock.advance(31000);
    await expect(result).rejects.toThrow("desktop_look");
    expect(work).not.toHaveBeenCalled();
    expect(await readExactly(peer, 14)).toEqual(
      Buffer.concat([Buffer.of(4, 0, 0, 0, 0, 0, 255, 225), pointer(0, edge)]),
    );
    await service.drive("one", "look", signal, ask, async () => "visible");
    expect(await service.drive("one", "tap", signal, ask, work)).toBe(true);
    peer.resume();
    await vi.waitFor(() => expect(peer.readableEnded).toBe(true));
    if (quality === "still")
      await vi.waitFor(() => expect(keepClipboard).toHaveBeenCalledWith("old"));
  },
);

/** Shows a desktop to a client that takes video. `paint` fills it with one grey. */
async function film(size = small) {
  const { service, socket, connect } = setup();
  const device = await service.start("one");
  const client = connect(true, false, true);
  const { paint, peer } = await paintsFor(
    socket,
    () => client.call("devices.attach", { device, transfer: 1, quality: "high" }),
    size,
  );
  const pictures = new DevicePictures();
  const answer = (value: Parameters<typeof encodeDeviceAnswer>[0]) =>
    client.send(encodeDeviceAnswer(value));
  let read = 0;
  let received = 0;
  const sizes: unknown[] = [];
  const next = async () => {
    for (;;) {
      await vi.waitFor(() => expect(client.data.length).toBeGreaterThan(read));
      const { bytes } = client.data[read++]!;
      received += bytes.length;
      const whole = pictures.receive(bytes);
      answer({ type: "confirm", received });
      if (whole && "bytes" in whole) return whole;
      if (whole) sizes.push(whole);
    }
  };
  return { paint, peer, next, answer, sizes, client };
}

const small = { width: 32, height: 18 };

/** A screen for whoever `watch` lets connect. `paint` fills it with one grey. */
async function paintsFor(socket: string, watch: () => unknown, { width, height } = small) {
  const server = createServer();
  onTestFinished(() => {
    server.close();
  });
  server.listen(socket);
  await once(server, "listening");
  const connected = once(server, "connection");
  await watch();
  const peer = (await connected)[0] as Socket;
  onTestFinished(() => {
    peer.destroy();
  });
  const size = [width >> 8, width & 255, height >> 8, height & 255];
  await handshake(peer, size);
  const paint = async (grey: number, takesMs = 0) => {
    await readExactly(peer, 10);
    await delay(takesMs);
    peer.write(Buffer.of(0, 0, 0, 1, 0, 0, 0, 0, ...size, 0, 0, 0, 0));
    peer.write(Buffer.alloc(width * height * 4, grey));
  };
  return { paint, peer };
}

/** Shows the same desktop over a line that always has room. */
async function directFilm() {
  const { socket } = setup();
  const line = new PictureLine({ write: () => {}, renew: () => {} });
  vi.spyOn(line, "hasRoom", "get").mockReturnValue(true);
  const picture = vi.spyOn(line, "picture");
  let view: DesktopView | undefined;
  const { paint } = await paintsFor(socket, () => {
    const work = { path: socket, quality: "high", encoder: findEncoder() } as const;
    view = new DesktopView(
      work,
      line,
      () => {},
      () => {},
    );
  });
  onTestFinished(() => view!.stop());
  return { paint, picture, view: view! };
}

const withoutEncoder = findEncoder() ? "" : " (missing ffmpeg)";
test.skipIf(process.platform !== "linux" || !!withoutEncoder)(
  "a desktop is a video, sharper at rest and full again on request" + withoutEncoder,
  async () => {
    const { paint, next, answer } = await film();
    await paint(40);
    const first = await next();
    expect(first).toMatchObject({ isFull: true, isImage: false });
    expect([...first.bytes.subarray(0, 5)]).toEqual([0, 0, 0, 1, 0x67]);
    await paint(90);
    expect(await next()).toMatchObject({ isFull: false, isImage: false });
    expect(await next()).toMatchObject({ isFull: false, isImage: false });
    answer({ type: "renew" });
    await vi.waitFor(async () => expect((await next()).isFull).toBe(true));
  },
);

test.skipIf(process.platform !== "linux" || !!withoutEncoder)(
  "a video is as large as it is shown, and clicks count on the whole desktop" + withoutEncoder,
  async () => {
    const screen = { width: 1920, height: 1080 };
    const { paint, peer, next, answer, sizes, client } = await film(screen);
    await paint(40);
    expect(await next()).toMatchObject({ isFull: true });
    expect(sizes).toEqual([screen]);
    const showAt = async (width: number, height: number) => {
      answer({ type: "shown", width, height });
      await vi.waitFor(async () => expect((await next()).isFull).toBe(true));
    };
    await showAt(1000, 562);
    await showAt(300, 169);
    await showAt(1500, 844);
    expect(sizes).toEqual([
      screen,
      { width: 1280, height: 720, screen },
      { width: 960, height: 540, screen },
      screen,
    ]);
    answer({ type: "shown", width: 1000, height: 562 });
    await vi.waitFor(async () => expect((await next()).isFull).toBe(true));
    await readExactly(peer, 10);
    client.send(encodeDesktopInput({ type: "pointer", buttons: 1, x: 1, y: 1 }));
    expect(await readExactly(peer, 6)).toEqual(Buffer.of(5, 1, 7, 127, 4, 55));
  },
);

test.skipIf(process.platform !== "linux" || !!withoutEncoder)(
  "the time a desktop takes to give a picture does not slow its video down" + withoutEncoder,
  async () => {
    const { paint } = await directFilm();
    await paint(0);
    const count = 30;
    const start = performance.now();
    for (let i = 1; i <= count; i++) await paint(i * 8, 25);
    const each = (performance.now() - start) / count;
    expect(each).toBeGreaterThan(30);
    expect(each).toBeLessThan(50);
  },
);

test.skipIf(process.platform !== "linux" || !!withoutEncoder)(
  "a video goes on when its line turns out slow, and starts over only once" + withoutEncoder,
  async () => {
    const { paint, picture, view } = await directFilm();
    const fulls = () => picture.mock.calls.filter(([{ isFull }]) => isFull).length;
    await paint(40);
    await vi.waitFor(() => expect(fulls()).toBe(1));
    // One of these comes while a picture is being made.
    const lower = setInterval(() => view.lower(), 1);
    onTestFinished(() => clearInterval(lower));
    await paint(90);
    await vi.waitFor(() => expect(fulls()).toBe(2));
    const before = picture.mock.calls.length;
    await paint(140);
    await vi.waitFor(() => expect(picture.mock.calls.length).toBeGreaterThan(before + 1));
    expect(fulls()).toBe(2);
  },
);

test.skipIf(process.platform !== "linux")(
  "an ffmpeg that cannot encode leaves the desktop with images",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ws-desk-encoder-"));
    writeFileSync(join(dir, "ffmpeg"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    vi.stubEnv("PATH", dir + ":/usr/bin:/bin");
    onTestFinished(() => {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    });
    const { paint, next } = await film();
    await paint(40);
    expect(await next()).toMatchObject({ isFull: true, isImage: true });
  },
);

async function clipboard(peer: Socket, send: (bytes: Uint8Array) => void) {
  const cut = (action: number) =>
    peer.write(Buffer.of(3, 0, 0, 0, 255, 255, 255, 252, action, 0, 0, 1));
  const offered = async () => {
    cut(2);
    const head = await readExactly(peer, 12);
    expect(head[8]).toBe(16);
    return inflateSync(await readExactly(peer, -head.readInt32BE(4) - 4)).toString("utf8", 4);
  };
  cut(31);
  await readExactly(peer, 28);
  peer.write(Buffer.of(3, 0, 0, 0, 0, 0, 0, 3, 111, 108, 100));
  send(encodeDeviceInput({ type: "text", text: "A" }));
  expect([...(await readExactly(peer, 16))]).toEqual([
    4, 1, 0, 0, 0, 0, 0, 65, 4, 0, 0, 0, 0, 0, 0, 65,
  ]);
  const texts = ["a\tb\r\nc", "一", "二🌺"];
  for (const text of texts) send(encodeDeviceInput({ type: "text", text }));
  for (const text of texts) {
    expect((await readExactly(peer, 12))[8]).toBe(8);
    const key = (symbol: number, down: number) => Buffer.of(4, down, 0, 0, 0, 0, 255, symbol);
    expect(await readExactly(peer, 32)).toEqual(
      Buffer.concat([key(225, 1), key(99, 1), key(99, 0), key(225, 0)]),
    );
    expect(await offered()).toBe(text + "\0");
  }
  expect((await readExactly(peer, 12))[8]).toBe(8);
  expect(await offered()).toBe("old\0");
}

test.skipIf(process.platform !== "linux")(
  "control belongs to one attached view until give back or detach, even across an idle minute",
  async () => {
    const { service, clock, socket, connect, devices } = setup();
    const server = createServer();
    onTestFinished(() => {
      server.close();
    });
    server.listen(socket);
    await once(server, "listening");
    const device = await service.start("one");
    const attach = async (control: boolean) => {
      const client = connect(true, control);
      const connected = once(server, "connection");
      await client.call("devices.attach", { device, transfer: 1, quality: "high" });
      const peer = (await connected)[0] as Socket;
      onTestFinished(() => {
        peer.destroy();
      });
      await handshake(peer);
      await readExactly(peer, 10);
      const request = (action: string) => client.call("devices.control", { transfer: 1, action });
      return { peer, request, client };
    };
    const phone = await attach(false);
    expect(await phone.request("take")).toMatchObject({ error: { code: "unsupported" } });
    phone.client.send(encodeDesktopInput({ type: "pointer", buttons: 8, x: 0, y: 0 }));
    const paste = { transfer: 1, action: "paste", text: "one\ttwo\nthree" };
    const checkPaste = async ({ client, peer }: Awaited<ReturnType<typeof attach>>) => {
      client.request(1000, "devices.control", paste);
      const reply = (id: number) => client.sent.find((m) => m.type === "reply" && m.id === id);
      await vi.waitFor(() => expect(reply(1000)).toMatchObject({ error: { code: "failed" } }));
      peer.write(Buffer.of(3, 0, 0, 0, 255, 255, 255, 252, 31, 0, 0, 1));
      await readExactly(peer, 28);
      client.request(1001, "devices.control", paste);
      expect((await readExactly(peer, 44))[8]).toBe(8);
      expect(reply(1001)).toBeUndefined();
      peer.write(Buffer.of(3, 0, 0, 0, 255, 255, 255, 252, 2, 0, 0, 1));
      const head = await readExactly(peer, 12);
      expect(
        inflateSync(await readExactly(peer, -head.readInt32BE(4) - 4)).toString("utf8", 4),
      ).toBe("one\ttwo\r\nthree\0");
      await vi.waitFor(() => expect(reply(1001)).toMatchObject({ result: {} }));
    };
    await checkPaste(phone);
    await readExactly(phone.peer, 12);
    const first = await attach(true);
    const second = await attach(true);
    expect(await first.request("copy")).toHaveProperty("error");
    phone.client.send(encodeDesktopInput({ type: "pointer", buttons: 1, x: 0, y: 0 }));
    expect(await first.request("take")).toMatchObject({ error: { code: "conflict" } });
    phone.client.send(encodeDesktopInput({ type: "pointer", buttons: 0, x: 1, y: 0 }));
    expect(await readExactly(phone.peer, 12)).toEqual(
      Buffer.of(5, 1, 0, 0, 0, 0, 5, 0, 0, 1, 0, 0),
    );
    expect(await first.request("take")).toMatchObject({ result: {} });
    expect(await second.request("take")).toMatchObject({ error: { code: "conflict" } });
    expect(await second.request("copy")).toHaveProperty("error");
    expect(await second.client.call("devices.control", paste)).toMatchObject({
      error: { code: "failed" },
    });
    expect(await phone.client.call("devices.control", paste)).toMatchObject({
      error: { code: "failed", message: "Another window controls this desktop." },
    });
    const touches = service.rows()[0]?.use;
    expect(touches?.person).toEqual({});
    phone.client.send(encodeDesktopInput({ type: "pointer", buttons: 1, x: 0, y: 0 }));
    await second.client.call("devices.giveBack", { device });
    first.peer.write(Buffer.of(3, 0, 0, 0, 0, 0, 0, 3, 111, 108, 100));
    await vi.waitFor(async () =>
      expect(await first.request("copy")).toMatchObject({ result: { text: "old" } }),
    );
    const pointer = (buttons: number) =>
      first.client.send(encodeDesktopInput({ type: "pointer", x: 1, y: 0, buttons }));
    pointer(9);
    expect(await readExactly(first.peer, 6)).toEqual(Buffer.of(5, 1, 0, 1, 0, 0));
    first.peer.write(buttonsExtension());
    first.peer.write(
      Buffer.of(0, 0, 0, 1, 0, 0, 0, 0, 0, 2, 0, 1, 0, 0, 0, 0, 7, 0, 0, 0, 0, 0, 0, 0),
    );
    await vi.waitFor(() => expect(first.client.data).toHaveLength(2));
    for (const buttons of [8, 25, 16, 0]) pointer(buttons);
    expect(await readExactly(first.peer, 27)).toEqual(
      Buffer.concat([
        Buffer.of(5, 128, 0, 1, 0, 0, 1),
        Buffer.of(5, 129, 0, 1, 0, 0, 3),
        Buffer.of(5, 128, 0, 1, 0, 0, 2),
        Buffer.of(5, 0, 0, 1, 0, 0),
      ]),
    );
    const work = vi.fn(async () => true);
    const run = () => service.run("one", "tap", new AbortController().signal, work);
    const waiting = Promise.all([run(), run()]);
    await delay(0);
    clock.advance(90000);
    expect(
      await service.run("one", "look", new AbortController().signal, async () => "visible"),
    ).toBe("visible");
    await delay(0);
    expect(service.rows()[0]?.use?.person).toEqual({});
    expect(work).not.toHaveBeenCalled();
    await checkPaste(first);
    first.client.send(encodeDeviceInput({ type: "text", text: "一" }));
    await readExactly(first.peer, 44);
    pointer(1);
    const beforeRelease = devices.uses.touches(device);
    await first.client.call("devices.giveBack", { device });
    expect(devices.uses.touches(device)).toBe(beforeRelease + 1);
    expect((await readExactly(first.peer, 12))[8]).toBe(8);
    expect(await waiting).toEqual([true, true]);
    pointer(0);
    expect(await readExactly(first.peer, 6)).toEqual(Buffer.of(5, 0, 0, 1, 0, 0));
    expect(phone.peer.readableLength).toBe(0);
    expect(await first.request("take")).toMatchObject({ result: {} });
    first.client.send(encodeDeviceInput({ type: "touch", phase: "down", finger: 0, x: 1, y: 0 }));
    await first.client.call("devices.giveBack", { device });
    expect(await second.request("take")).toMatchObject({ result: {} });
    const again = run();
    await delay(0);
    expect(work).toHaveBeenCalledTimes(2);
    await second.client.call("devices.detach", { transfer: 1 });
    expect(await again).toBe(true);
    expect(await second.request("take")).toHaveProperty("error");
  },
);
