import {
  DevicePictures,
  encodeDataFrame,
  encodeDeviceAnswer,
  encodeDeviceInput,
  errorCode,
  type DeviceInput,
  type DeviceList,
  type DevicePicture,
  type Message,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { setupConnection, setupHandlers } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { Devices } from "./devices.ts";
import { DeviceRefused } from "./platform.ts";
import { createDeviceHandlers } from "./handlers.ts";
import { FakePlatform, noBuilds, pixel, roomy } from "./test-platform.ts";

const picture = (time: number, isFull = false): DevicePicture => ({
  isFull,
  isImage: false,
  time,
  bytes: Uint8Array.of(time),
});

const settled = () => new Promise((resolve) => setImmediate(resolve));

function setup(platform = new FakePlatform()) {
  const clock = new TestClock();
  const logs: string[] = [];
  const devices = new Devices({
    platform,
    clock,
    log: (line) => logs.push(line),
    isWorking: () => true,
    ...roomy(),
  });
  const handlers = { ...setupHandlers(), ...createDeviceHandlers(devices, noBuilds) };
  const connect = (features: string[] = []) => {
    const made = setupConnection({ handlers });
    made.hello(features);
    let id = 0;
    return {
      ...made,
      async call(method: string, params: unknown = {}): Promise<Message | undefined> {
        const own = ++id;
        made.request(own, method, params);
        await settled();
        return made.sent.find((message) => message.type === "reply" && message.id === own);
      },
      events: (name: string) =>
        made.sent.flatMap((message) =>
          message.type === "event" && message.name === name ? [message.data] : [],
        ),
      seen(transfer: number) {
        const pictures = new DevicePictures();
        return made.data
          .filter((each) => each.transfer === transfer)
          .flatMap(({ bytes }) => pictures.receive(bytes) ?? [])
          .map((each) => ("time" in each ? each.time : each));
      },
      answer: (transfer: number, answer: Parameters<typeof encodeDeviceAnswer>[0]) =>
        made.connection.receive(encodeDataFrame(transfer, encodeDeviceAnswer(answer))),
      confirm(transfer: number) {
        const received = made.data.reduce(
          (total, frame) => total + (frame.transfer === transfer ? frame.bytes.length : 0),
          0,
        );
        this.answer(transfer, { type: "confirm", received });
      },
      act: (transfer: number, input: DeviceInput) =>
        made.connection.receive(encodeDataFrame(transfer, encodeDeviceInput(input))),
    };
  };
  return { platform, clock, logs, devices, connect };
}

const attach = { device: pixel.id, transfer: 7, quality: "high" };

describe("the devices of a server", () => {
  test("are listed, and followed only while somebody watches", async () => {
    const { platform, connect } = setup();
    const client = connect();
    const list = { tools: "ready", devices: [pixel] };
    expect(await client.call("devices.list")).toMatchObject({ result: list });
    expect(platform.watchers).toBe(0);
    expect(await client.call("devices.list", { watch: true })).toMatchObject({ result: list });
    expect(client.events("devices.changed")).toEqual([]);
    platform.changed("ready", []);
    platform.changed("ready", []);
    expect(client.events("devices.changed")).toEqual([{ tools: "ready", devices: [] }]);
    await client.call("devices.unwatch");
    expect(platform.watchers).toBe(0);
    client.request(98, "devices.list", { watch: true });
    client.request(99, "devices.unwatch", {});
    await settled();
    expect(platform.watchers).toBe(0);
    await client.call("devices.list", { watch: true });
    expect(platform.watchers).toBe(1);
    client.connection.closed();
    expect(platform.watchers).toBe(0);
  });

  test("send one video to everybody who looks, and stop it after the last", async () => {
    const { platform, clock, connect } = setup();
    const [first, second] = [connect(), connect()];
    expect(await first.call("devices.attach", attach)).toMatchObject({ result: {} });
    const { sink } = platform.videos[0]!;
    sink.size({ width: 576, height: 1280 });
    sink.picture(picture(1, true));
    await second.call("devices.attach", attach);
    clock.advance(1_000);
    expect(platform.videos).toHaveLength(1);
    expect(platform.videos[0]!.renewed).toBe(1);
    sink.picture(picture(2));
    sink.picture(picture(3, true));
    expect(first.seen(7)).toEqual([{ width: 576, height: 1280 }, 1, 2, 3]);
    expect(second.seen(7)).toEqual([{ width: 576, height: 1280 }, 3]);
    first.answer(7, { type: "renew" });
    clock.advance(1_000);
    expect(platform.videos[0]!.renewed).toBe(2);

    await first.call("devices.detach", { transfer: 7 });
    expect(platform.running).toHaveLength(1);
    second.connection.closed();
    expect(platform.running).toHaveLength(0);
    expect([platform.watchers, clock.pending]).toEqual([0, 0]);
  });

  test("take what people do, keep their fingers apart, and leave none down", async () => {
    const { platform, connect } = setup();
    const [first, second] = [connect(), connect()];
    await first.call("devices.attach", attach);
    await second.call("devices.attach", attach);
    const { done, sink } = platform.videos[0]!;
    sink.size({ width: 576, height: 1280 });
    const touch = (phase: "down" | "move" | "up") =>
      ({ type: "touch", phase, finger: 0, x: 1, y: 0 }) as const;
    first.act(7, touch("move"));
    expect(done).toEqual([]);
    first.act(7, touch("down"));
    second.act(7, touch("down"));
    second.act(7, touch("up"));
    first.act(7, { type: "key", key: "back" });
    const [one, two, up, key] = done as Extract<DeviceInput, { type: "touch" }>[];
    expect([one, two, up, key].map((each) => each && "phase" in each && each.phase)).toEqual([
      "down",
      "down",
      "up",
      false,
    ]);
    expect(two!.finger).toBe(up!.finger);
    expect(one!.finger).not.toBe(two!.finger);
    await first.call("devices.detach", { transfer: 7 });
    expect(done.slice(4)).toEqual([{ ...one, phase: "cancel" }]);
    first.act(7, touch("down"));
    expect(done).toHaveLength(5);
  });

  test("tell who uses them, and let the agent wait while any person touches one", async () => {
    const { clock, connect, devices, platform } = setup();
    const [watching, touching] = [connect(), connect()];
    await watching.call("devices.list", { watch: true });
    await touching.call("devices.attach", attach);
    platform.videos[0]!.sink.size({ width: 576, height: 1280 });
    const uses = () => watching.events("devices.changed").map((list) => usesIn(list)[0]);
    const usesIn = (list: unknown) => (list as DeviceList).devices.map(({ use }) => use);
    const { signal } = new AbortController();
    const tap = () => devices.uses.run(pixel.id, "one", "tap", signal, async () => "done");
    await tap();
    expect(uses()).toEqual([{ session: "one", act: "tap" }]);
    touching.act(7, { type: "touch", phase: "down", finger: 0, x: 0.5, y: 0.5 });
    expect(uses().at(-1)).toEqual({ session: "one", person: {} });
    const waiting = tap();
    await watching.call("devices.giveBack", { device: pixel.id });
    expect(uses().at(-1)).toEqual({ session: "one", person: {} });
    for (let second = 0; second < 40; second++) clock.advance(1_000);
    expect(uses().at(-1)).toEqual({ session: "one", person: {} });
    touching.act(7, { type: "touch", phase: "up", finger: 0, x: 0.5, y: 0.5 });
    await watching.call("devices.giveBack", { device: pixel.id });
    expect(await waiting).toBe("done");
    expect(uses().at(-1)).toEqual({ session: "one", act: "tap" });
  });

  test("refuse what is not there, does not run yet, or is shown too often", async () => {
    const { platform, connect } = setup();
    const client = connect();
    const refusal = (code: string) => ({ error: { code } });
    expect(await client.call("devices.attach", { ...attach, device: "none" })).toMatchObject(
      refusal(errorCode.notFound),
    );
    for (let transfer = 1; transfer <= 4; transfer++)
      await client.call("devices.attach", { ...attach, transfer });
    expect(await client.call("devices.attach", attach)).toMatchObject(
      refusal(errorCode.limitReached),
    );
    await client.call("devices.detach", { transfer: 4 });
    expect(await client.call("devices.attach", { ...attach, transfer: 1 })).toMatchObject(
      refusal(errorCode.invalidParams),
    );
    platform.changed("ready", [{ ...pixel, state: "starting" }]);
    expect(client.events("devices.ended")).toHaveLength(3);
    await client.call("devices.list", { watch: true });
    platform.changed("ready", [{ ...pixel, state: "starting" }]);
    expect(await client.call("devices.attach", attach)).toMatchObject(refusal(errorCode.failed));
  });

  test("tell that a device is gone", async () => {
    const { platform, connect } = setup();
    const client = connect();
    await client.call("devices.attach", attach);
    platform.changed("ready", []);
    expect(client.events("devices.ended")).toEqual([{ transfer: 7, reason: "gone" }]);
    expect([platform.running.length, platform.watchers]).toEqual([0, 0]);
  });

  test("send one more full picture when the screen comes to rest", async () => {
    const { platform, clock, connect } = setup();
    await connect().call("devices.attach", attach);
    const video = platform.videos[0]!;
    const send = (times: number, everyMs: number) => {
      for (let i = 0; i < times; i++) {
        clock.advance(everyMs);
        video.sink.picture(picture(clock.now(), i === 0));
      }
    };
    send(100, 16);
    expect(video.renewed).toBe(0);
    clock.advance(1_000);
    expect(video.renewed).toBe(1);
    send(8, 100);
    clock.advance(20_000);
    expect(video.renewed).toBe(1);
    send(30, 16);
    clock.advance(1_000);
    expect(video.renewed).toBe(2);
    send(30, 16);
    clock.advance(1_000);
    expect(video.renewed).toBe(2);
    clock.advance(5_000);
    expect(video.renewed).toBe(3);
  });

  test("go on in the low quality when the device cannot encode the high one in time", async () => {
    const { platform, clock, connect } = setup();
    const [first, second] = [connect(), connect()];
    await first.call("devices.attach", attach);
    await second.call("devices.attach", attach);
    const { sink } = platform.videos[0]!;
    sink.size({ width: 576, height: 1280 });
    const low = connect();
    await low.call("devices.attach", { ...attach, quality: "low" });
    const smaller = platform.videos[1]!;
    smaller.sink.size({ width: 480, height: 960 });
    const tenPictures = async (startLag: number, lagEach: number) => {
      for (let i = 0; i < 10; i++) {
        clock.advance(200);
        sink.picture(picture(clock.now() - startLag - i * lagEach, i === 0));
      }
      await settled();
    };
    await tenPictures(5_000, 0);
    await tenPictures(5_400, 0);
    await tenPictures(5_000, 90);
    expect(platform.running.map(({ quality }) => quality)).toEqual(["high", "low"]);
    await tenPictures(5_600, 100);
    const qualities = () => platform.running.map(({ quality }) => quality);
    expect(qualities()).toEqual(["low"]);
    const down = { type: "touch", phase: "down", finger: 0, x: 1, y: 0 } as const;
    first.act(7, down);
    low.act(7, { type: "key", key: "back" });
    expect(smaller.done).toEqual([{ type: "key", key: "back" }]);
    first.confirm(7);
    second.act(7, down);
    first.act(7, down);
    expect(smaller.done.slice(1)).toEqual([{ ...down, finger: expect.any(Number) }]);
    await low.call("devices.detach", { transfer: 7 });

    const again = async () => {
      await first.call("devices.detach", { transfer: 7 });
      await second.call("devices.detach", { transfer: 7 });
      await first.call("devices.attach", attach);
      return qualities();
    };
    expect(await again()).toEqual(["low"]);
    clock.advance(6 * 60_000);
    expect(await again()).toEqual(["high"]);
  });

  test("turning cancels held fingers and pauses each viewer before the new size", async () => {
    const { platform, connect } = setup();
    const first = connect();
    const second = connect();
    await first.call("devices.attach", attach);
    await second.call("devices.attach", attach);
    const { sink, done } = platform.videos[0]!;
    const down = { type: "touch", phase: "down", finger: 0, x: 1, y: 0 } as const;
    sink.size({ width: 576, height: 1280 });
    sink.picture(picture(1, true));
    first.act(7, down);
    sink.size({ width: 1280, height: 576 });
    second.act(7, down);
    expect(done).toEqual([done[0], { ...done[0], phase: "cancel" }]);
    for (const client of [first, second])
      expect(client.data.at(-2)?.bytes).toEqual(Uint8Array.of(4));
    sink.picture(picture(2, true));
    first.confirm(7);
    first.act(7, { ...down, phase: "up" });
    second.act(7, down);
    expect(done).toHaveLength(2);
    first.act(7, down);
    expect(done.at(2)).toEqual({ ...down, finger: expect.any(Number) });
  });

  test("pause input for every viewer until the replacement video is ready", async () => {
    const { platform, clock, devices, connect } = setup();
    const first = connect();
    const second = connect();
    await first.call("devices.attach", attach);
    await second.call("devices.attach", attach);
    const size = { width: 576, height: 1280 };
    const down = { type: "touch", phase: "down", finger: 0, x: 1, y: 0 } as const;
    const { sink } = platform.videos[0]!;
    sink.size(size);
    sink.picture(picture(1, true));
    first.act(7, down);
    sink.ended("Interrupted");
    second.act(7, down);
    first.act(7, { type: "text", text: "lost" });
    expect(devices.uses.touches(pixel.id)).toBe(1);
    for (const client of [first, second])
      expect(client.data.at(-1)?.bytes).toEqual(Uint8Array.of(4));
    const joining = connect();
    await joining.call("devices.attach", attach);
    expect(joining.seen(7)).toEqual([]);
    clock.advance(500);
    const next = platform.videos[1]!;
    first.act(7, down);
    expect(next.done).toEqual([]);
    first.confirm(7);
    second.confirm(7);
    next.sink.size(size);
    next.sink.picture(picture(2, true));
    first.act(7, { ...down, phase: "move" });
    second.act(7, { ...down, phase: "up" });
    first.act(7, down);
    expect(next.done).toEqual([{ ...down, finger: expect.any(Number) }]);
    expect(first.seen(7)).toEqual([size, 1, size, 2]);
  });

  test("start a video that ended again, and go over to single images when that does not help", async () => {
    const { platform, clock, logs, connect } = setup();
    const client = connect();
    await client.call("devices.attach", attach);
    const image = Buffer.alloc(30, "89504e470d0a1a0a", "hex");
    image.writeUInt32BE(1080, 16);
    image.writeUInt32BE(2400, 20);
    platform.image = image;
    for (let i = 0; i < 4; i++) {
      const { sink } = platform.videos[i]!;
      platform.videos[i]!.stopped = true;
      sink.ended("No encoder");
      clock.advance(500);
    }
    await settled();
    expect(platform.videos).toHaveLength(4);
    expect(logs).toEqual(["The high picture of a device failed: No encoder"]);
    expect(client.seen(7)).toEqual([{ width: 1080, height: 2400 }, expect.any(Number)]);

    clock.advance(1_000);
    await settled();
    expect(client.seen(7)).toHaveLength(2);
    platform.image = undefined;
    for (let i = 0; i < 4; i++) {
      clock.advance(1_000);
      await settled();
    }
    expect(client.events("devices.ended")).toEqual([{ transfer: 7, reason: "failed" }]);
  });
});

test("tools are offered, installed and cancelled through the handlers", async () => {
  const { platform, devices, connect } = setup();
  const client = connect();
  expect(await client.call("devices.toolsOffer")).toMatchObject({
    error: { message: "This computer installs no tools for devices." },
  });
  const asked: string[] = [];
  const offer = { offer: "offer-1", download: 10, disk: 20, terms: "Terms" };
  platform.setup = {
    busy: false,
    moreVersions: async () => [{ version: "15", download: 10 }],
    offer: async (version) => ({ ...offer, ...(version && { terms: version }) }),
    install: async (name, emulator) => {
      asked.push(name, ...(emulator ? [emulator.version] : []));
      if (name !== offer.offer) throw new DeviceRefused("Look at it once more.");
    },
    cancel: async () => void asked.push("cancel"),
    close: async () => void asked.push("close"),
  };
  expect(await client.call("devices.toolsOffer")).toMatchObject({ result: offer });
  expect(await client.call("devices.moreVersions")).toMatchObject({
    result: { versions: [{ version: "15" }] },
  });
  expect(await client.call("devices.toolsOffer", { version: "15" })).toMatchObject({
    result: { terms: "15" },
  });
  await client.call("devices.installTools", {
    offer: "offer-1",
    emulator: { size: "phone", version: "15" },
  });
  expect(await client.call("devices.installTools", { offer: "offer-0" })).toMatchObject({
    error: { message: "Look at it once more." },
  });
  await client.call("devices.cancelTools");
  await client.call("devices.list", { watch: true });
  platform.changed("missing", [], undefined, { for: "emulators" });
  expect(client.events("devices.changed")).toEqual([
    { tools: "missing", devices: [], setup: { for: "emulators" } },
  ]);
  await devices.stop();
  expect(asked).toEqual(["offer-1", "15", "offer-0", "cancel", "close"]);
});

test("a phone is paired and connected through the handlers, and a refusal says why", async () => {
  const { platform, connect } = setup();
  const client = connect();
  const pair = { code: "048213", address: "192.168.0.7:37123" };
  expect(await client.call("devices.pair", pair)).toMatchObject({
    error: { message: "The Android tools of this computer do not answer." },
  });
  const asked: unknown[] = [];
  platform.pairing = {
    pair: async (...params) => {
      asked.push(params);
      return "paired";
    },
    connect: async (address) => {
      throw new DeviceRefused(`Nothing at ${address}`);
    },
  };
  expect(await client.call("devices.pair", pair)).toMatchObject({ result: { state: "paired" } });
  expect(asked).toEqual([[pair.code, pair.address]]);
  expect(await client.call("devices.connect", { address: "phone:1" })).toMatchObject({
    error: { code: "failed", message: "Nothing at phone:1" },
  });
  for (const wrong of [{ code: "12345" }, { ...pair, address: "192.168.0.7" }])
    expect(await client.call("devices.pair", wrong)).toMatchObject({
      error: { code: "invalid_params" },
    });
  expect(platform.watchers).toBe(0);
});

test("test changes belong to the Android transfer on the requesting connection", async () => {
  const { platform, devices, connect } = setup();
  const features = ["device-test-controls"];
  const owner = connect(features),
    other = connect(features);
  const seen: string[] = [];
  Object.assign(platform, {
    conditions: async (device: string, change?: unknown) => {
      if (change) seen.push(device);
      return { available: ["fontScale"], fontScale: change ? 1.3 : 1.2 };
    },
  });
  const request = { transfer: 7, change: { kind: "fontScale", value: 1.3 } };
  await owner.call("devices.attach", attach);
  expect(await other.call("devices.setCondition", request)).toHaveProperty("error");
  expect(await owner.call("devices.conditions", { transfer: 7 })).toMatchObject({
    result: { fontScale: 1.2 },
  });
  expect(
    await owner.call("devices.setCondition", {
      ...request,
      change: { kind: "location", latitude: -99, longitude: 0 },
    }),
  ).toMatchObject({ error: { code: "invalid_params" } });
  expect(await owner.call("devices.setCondition", request)).toMatchObject({
    result: { fontScale: 1.3 },
  });
  expect(devices.uses.touches(pixel.id)).toBe(1);
  await owner.call("devices.detach", { transfer: 7 });
  expect(await owner.call("devices.setCondition", request)).toHaveProperty("error");
  expect(seen).toEqual([pixel.id]);
  expect(await connect().call("devices.conditions", { transfer: 7 })).toMatchObject({
    error: { code: errorCode.unsupported },
  });
});
test("a helper-aware list distinguishes disabled support from unresponsive tools", async () => {
  const { platform, connect, devices } = setup();
  platform.tools = "failed";
  platform.devices = [];
  const client = connect(["device-helper-settings"]);
  const legacy = connect();
  const failed = { tools: "failed", devices: [] };
  expect(await client.call("devices.list", { watch: true })).toMatchObject({ result: failed });
  await legacy.call("devices.list", { watch: true });
  await client.call("devices.setHelpers", { enabled: false });
  const off = { ...failed, androidOff: true };
  expect(client.events("devices.changed").at(-1)).toEqual(off);
  expect(await client.call("devices.list")).toMatchObject({ result: off });
  expect(await legacy.call("devices.list")).toMatchObject({
    error: { message: expect.stringContaining("Android support is off") },
  });
  await client.call("devices.setHelpers", { enabled: true });
  expect(client.events("devices.changed").at(-1)).toEqual(failed);
  expect(legacy.events("devices.changed")).not.toContainEqual(off);
  client.connection.closed();
  legacy.connection.closed();
  await devices.stop();
});

test("switching support off ends streams and tracking until explicitly enabled", async () => {
  const platform = new FakePlatform();
  const emulators = platform.addEmulators(pixel);
  const { devices, connect } = setup(platform);
  const client = connect(["device-helper-settings"]);
  await client.call("devices.list", { watch: true });
  await client.call("devices.attach", attach);
  expect(platform.watchers).toBe(1);
  expect(await client.call("devices.setHelpers", { enabled: false })).toMatchObject({
    result: { enabled: false },
  });
  expect(platform.watchers).toBe(0);
  expect(platform.videos[0]?.stopped).toBe(true);
  expect(emulators.isClosed).toBe(true);
  expect(client.events("devices.ended")).toEqual([{ transfer: 7, reason: "gone" }]);
  expect(await connect().call("devices.attach", attach)).toMatchObject({
    error: { message: expect.stringContaining("off") },
  });
  expect(await devices.list()).toMatchObject({ devices: [] });
  expect(platform.watchers).toBe(0);
  expect(await client.call("devices.setHelpers", { enabled: true })).toMatchObject({
    result: { enabled: true },
  });
  expect(platform.watchers).toBe(1);
  client.connection.closed();
  await devices.stop();
});

test("cancelling setup with Android off never starts tracking, and shutdown reports a failed cleanup", async () => {
  const { platform, devices, connect } = setup();
  const client = connect(["device-helper-settings", "device-tools"]);
  await client.call("devices.setHelpers", { enabled: false });
  let busy = false;
  const offer = { offer: "install-1", terms: "Terms", download: 1, disk: 1 };
  platform.setup = {
    get busy() {
      return busy;
    },
    moreVersions: async () => [],
    offer: async () => offer,
    install: async () => {
      busy = true;
    },
    cancel: async () => {
      busy = false;
    },
    close: async () => {},
  };
  await client.call("devices.list", { watch: true });
  expect(await client.call("devices.toolsOffer")).toMatchObject({ result: offer });
  await client.call("devices.installTools", { offer: offer.offer });
  expect(busy).toBe(true);
  await client.call("devices.cancelTools");
  expect(busy).toBe(false);
  expect(await client.call("devices.helperStatus")).toMatchObject({ result: { enabled: false } });
  expect(platform.watchers).toBe(0);
  expect(() => devices.requireAndroid()).toThrow("off");
  platform.setup.cancel = async () => {
    throw new Error("failed cleanup");
  };
  expect(await client.call("devices.setHelpers", { enabled: false })).toMatchObject({
    error: { message: expect.stringContaining("could not stop") },
  });
  expect(platform.watchers).toBe(0);
  await devices.stop();
});
