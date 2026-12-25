import type { Device, DeviceList } from "@whaleshark/protocol";
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import { Devices } from "./devices.ts";
import { FakePlatform, pixel, roomy, tablet } from "./test-platform.ts";

const minute = 60_000;
const gigabyte = 1024 ** 3;
const settled = () => new Promise((resolve) => setImmediate(resolve));

async function setup(...running: Device[]) {
  const platform = new FakePlatform();
  const emulators = platform.addEmulators(...running);
  const clock = new TestClock();
  const working = new Set<string>();
  const computer = roomy();
  const memory = { total: 64 * gigabyte, free: (60 * gigabyte) as number | undefined };
  const devices = new Devices({
    ...computer,
    memory: () => memory,
    platform,
    clock,
    log: () => {},
    isWorking: (session) => working.has(session),
  });
  onTestFinished(() => devices.stop());
  let last: DeviceList = { tools: "ready", devices: [] };
  const { list, stop } = devices.follow((next) => (last = next));
  last = await list;
  const row = (id: string) => last.devices.find((device) => device.id === id);
  const pass = async (ms: number) => {
    for (let gone = 0; gone < ms; gone += minute / 2) {
      clock.advance(minute / 2);
      await settled();
    }
  };
  const { starts } = devices;
  return { ...computer, platform, emulators, devices, starts, working, memory, row, pass, stop };
}

const phone: Device = { ...pixel, id: "avd:Phone", name: "Phone", state: "off" };

describe("the start of an emulator", () => {
  test("goes at once when there is room, and tells the id that it has from then on", async () => {
    const { starts, row, emulators } = await setup();
    const { device, started } = await starts.start(tablet.id);
    expect(await started).toBe(device);
    expect(row(device)?.state).toBe("starting");
    expect(row(tablet.id)).toBeUndefined();
    expect((await starts.start(device)).device).toBe(device);
    expect(emulators.asked).toEqual([`start ${tablet.id}`]);
  });

  test("waits for one that the person or somebody else started, and never stops that", async () => {
    const { starts, row, emulators, pass, devices } = await setup(pixel);
    const { device, started } = await starts.start(tablet.id, "one");
    expect(device).toBe(tablet.id);
    expect(row(tablet.id)).toMatchObject({ state: "off", waitsFor: pixel.id });
    expect(starts.blocker(tablet.id)?.name).toBe("Pixel 9");
    await pass(40 * minute);
    expect(emulators.asked).toEqual([]);
    emulators.end(pixel.id);
    await settled();
    expect(await started).toMatch(/^emulator-/);
    expect((await devices.list()).devices.some(({ waitsFor }) => waitsFor)).toBe(false);
  });

  test("waits in the order of the wishes, and may be given up", async () => {
    const { starts, platform, emulators, row } = await setup(pixel);
    platform.devices = [...platform.devices, phone];
    platform.tell();
    const first = await starts.start(tablet.id, "one");
    const second = await starts.start(phone.id);
    starts.giveUp(phone.id, "one");
    expect(row(phone.id)?.waitsFor).toBe(pixel.id);
    await starts.stop(tablet.id);
    await expect(first.started).rejects.toThrow("cancelled");
    expect(row(tablet.id)?.waitsFor).toBeUndefined();
    emulators.end(pixel.id);
    expect(await second.started).toMatch(/^emulator-/);
    expect(emulators.asked).toEqual([`start ${phone.id}`]);
  });

  test("stops one that an agent started and that nobody has", async () => {
    const { starts, platform, emulators, working, row } = await setup();
    working.add("one");
    const { device } = await starts.start(tablet.id, "one");
    emulators.boot(device);
    platform.devices = [...platform.devices, phone];
    platform.tell();
    const { started } = await starts.start(phone.id, "two");
    expect(row(phone.id)?.waitsFor).toBe(device);
    expect(emulators.asked).toHaveLength(1);
    working.clear();
    starts.check();
    await settled();
    expect(emulators.asked.at(-1)).toBe(`stop ${device}`);
    expect(row(device)?.isStopping).toBe(true);
    emulators.end(device);
    expect(await started).not.toBe(device);
  });

  test("takes as many at once as the person allows", async () => {
    const { starts, row, notes, devices } = await setup(pixel);
    const { started } = await starts.start(tablet.id);
    starts.setAtOnce(2);
    expect(row(await started)?.state).toBe("starting");
    expect(notes.values.atOnce).toBe(2);
    expect((await devices.list()).emulators).toEqual({ atOnce: 2, memory: 64 * gigabyte });
  });

  test("looks at the free memory first", async () => {
    const short = await setup();
    short.memory.free = 1.5 * gigabyte;
    await expect(short.starts.start(tablet.id)).rejects.toThrow(
      "It needs about 4 GB, and 2 GB is free",
    );
    expect(short.row(tablet.id)?.waitsFor).toBeUndefined();

    const starting = await setup({ ...pixel, state: "starting" });
    starting.starts.setAtOnce(2);
    starting.memory.free = 7 * gigabyte;
    await starting.starts.start(tablet.id);
    expect(starting.row(tablet.id)?.waitsFor).toBe(pixel.id);

    const mac = await setup();
    Object.assign(mac.memory, { free: undefined, total: 8 * gigabyte });
    expect((await mac.starts.start(tablet.id)).device).toMatch(/^emulator-/);
  });

  test("is refused where emulators cannot run", async () => {
    const { starts, emulators, platform } = await setup();
    emulators.found = { problem: "kvm-closed" };
    platform.tell();
    await expect(starts.start(tablet.id)).rejects.toThrow("cannot run emulators yet");
    await expect(starts.start("avd:None")).rejects.toThrow("not there any more");
  });
});

describe("the end of an emulator", () => {
  test("comes after 30 minutes without anybody, when an agent started it", async () => {
    const { starts, emulators, devices, pass, platform, stop } = await setup();
    const { device } = await starts.start(tablet.id, "one");
    emulators.boot(device);
    stop();
    await pass(20 * minute);
    await devices.uses.run(device, "two", "tap", new AbortController().signal, async () => {});
    await pass(20 * minute);
    expect(emulators.asked).toHaveLength(1);
    expect(platform.watchers).toBe(1);
    await pass(11 * minute);
    expect(emulators.asked.at(-1)).toBe(`stop ${device}`);
    emulators.end(device);
    await settled();
    expect(platform.watchers).toBe(0);
  });

  test("never comes by itself for one that the person started", async () => {
    const { starts, emulators, pass } = await setup();
    const { device } = await starts.start(tablet.id);
    emulators.boot(device);
    await pass(60 * minute);
    expect(emulators.asked).toHaveLength(1);
    await expect(starts.stop(device, "one")).rejects.toThrow("only the person stops it");
    await starts.stop(device);
    expect(emulators.asked.at(-1)).toBe(`stop ${device}`);
  });

  test("comes with the end of the server", async () => {
    const { starts, emulators, devices } = await setup(pixel);
    const { started } = await starts.start(tablet.id);
    await devices.stop();
    await expect(started).rejects.toThrow("The server stops");
    expect(emulators.isClosed).toBe(true);
  });
});
