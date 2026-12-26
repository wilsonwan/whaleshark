import type { Device, DeviceList } from "@whaleshark/protocol";
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import { AgentDevices } from "./agent-devices.ts";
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
  return {
    ...computer,
    clock,
    platform,
    emulators,
    devices,
    starts,
    working,
    memory,
    row,
    pass,
    stop,
  };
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

  test("stops a late launch after the person cancelled the wait", async () => {
    const { starts, emulators } = await setup(pixel);
    const launch = emulators.start.bind(emulators);
    let resume!: () => void;
    const pending = new Promise<void>((resolve) => {
      resume = resolve;
    });
    emulators.start = async (id) => {
      await pending;
      return launch(id);
    };
    const { started } = await starts.start(tablet.id);
    emulators.end(pixel.id);
    await settled();
    await starts.stop(tablet.id);
    await expect(started).rejects.toThrow("cancelled");
    resume();
    await settled();
    expect(emulators.asked.at(-1)).toMatch(/^stop emulator-/);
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

  test.each([undefined, 12])("counts each starting emulator with %s GB free", async (free) => {
    for (const first of [4, 8]) {
      const { starts, emulators, memory, platform, row } = await setup();
      memory.total = 16 * gigabyte;
      memory.free = free && free * gigabyte;
      starts.setAtOnce(3);
      const third = { ...phone, id: "avd:Third" };
      platform.devices = [...platform.devices, phone, third];
      platform.tell();
      emulators.needs = first * gigabyte;
      const { device } = await starts.start(tablet.id);
      if (!free) emulators.boot(device);
      emulators.needs = (12 - first) * gigabyte;
      expect((await starts.start(phone.id)).device).not.toBe(phone.id);
      emulators.needs = 4 * gigabyte;
      await starts.start(third.id);
      expect(row(third.id)?.waitsFor).toBe(device);
    }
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
  test("observations keep it awake without claiming control", async () => {
    const { starts, emulators, devices, clock, pass } = await setup();
    const agent = new AgentDevices({
      devices,
      clock,
      computer: () => "office",
      folder: async () => "",
    });
    const { device } = await starts.start(tablet.id, "one");
    emulators.boot(device);
    const call = { session: "one", device, signal: new AbortController().signal, check: () => {} };
    await pass(20 * minute);
    await agent.read(call);
    await pass(20 * minute);
    expect(emulators.asked).toHaveLength(1);
    expect(devices.uses.of(device)).toBeUndefined();
    await agent.picture(call);
    await pass(20 * minute);
    expect(emulators.asked).toHaveLength(1);
    await pass(10 * minute);
    expect(emulators.asked.at(-1)).toBe(`stop ${device}`);
  });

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

describe("an emulator of the server's own", () => {
  const settings = { size: "phone", version: "17" } as const;
  const smaller = { ...settings, size: "small" } as const;

  test("rejects settings based on an older Android before stopping", async () => {
    const { starts, emulators, platform } = await setup();
    emulators.found = { versions: ["17"] };
    platform.tell();
    const made = await starts.create(settings);
    const { device } = await starts.start(made);
    const old = { ...settings, version: "16" };
    await expect(starts.change(device, { ...old, memory: 4 }, old)).rejects.toThrow("settings");
    expect(emulators.asked).toEqual([`start ${made}`]);
  });

  test("only one editor can save the same starting settings", async () => {
    const { starts, emulators, platform } = await setup();
    emulators.found = { versions: ["17"] };
    platform.tell();
    const id = await starts.create(settings);
    const first = starts.change(id, smaller, settings);
    await expect(starts.change(id, { ...settings, memory: 4 }, settings)).rejects.toThrow(
      "settings",
    );
    await first;
    expect(emulators.asked).toEqual([`change ${id}`]);
  });

  test("is made only where that is possible", async () => {
    const { starts, emulators, platform, row } = await setup();
    await expect(starts.create(settings)).rejects.toThrow("cannot make emulators");
    emulators.found = { versions: ["17"] };
    platform.tell();
    expect(row(await starts.create(settings))).toMatchObject({ state: "off", settings });
  });

  test("stops for new settings and starts again, and one that is off stays off", async () => {
    const { starts, emulators, platform, row } = await setup();
    emulators.found = { versions: ["17"] };
    platform.tell();
    const made = await starts.create(settings);
    expect(await starts.change(made, smaller, settings)).toBe(made);
    expect(emulators.asked).toEqual([`change ${made}`]);
    const { device } = await starts.start(made);
    const stop = emulators.stop.bind(emulators);
    emulators.stop = async (id) => {
      await stop(id);
      emulators.end(id);
    };
    const again = await starts.change(device, settings);
    expect(emulators.asked.slice(1)).toEqual([
      `start ${made}`,
      `stop ${device}`,
      `change ${made}`,
      `start ${made}`,
    ]);
    expect(row(again)).toMatchObject({ state: "starting", settings });
    await starts.delete(again);
    expect(emulators.asked.at(-1)).toBe(`delete ${made}`);
    expect(row(made)).toBeUndefined();
  });

  test("is the only one that is changed or deleted", async () => {
    const { starts, emulators } = await setup(pixel);
    for (const id of [pixel.id, tablet.id]) {
      await expect(starts.change(id, settings)).rejects.toThrow("did not make this emulator");
      await expect(starts.delete(id)).rejects.toThrow("did not make this emulator");
    }
    expect(emulators.asked).toEqual([]);
  });
});
