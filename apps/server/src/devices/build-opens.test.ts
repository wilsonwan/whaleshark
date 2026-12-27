import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Device, DeviceList } from "@whaleshark/protocol";
import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import type { StoredBuild } from "../builds/builds.ts";
import { TestClock } from "../test-sessions.ts";
import { Adb } from "./adb.ts";
import { Android } from "./android.ts";
import { FakeAdb } from "./test-adb.ts";
import { Devices } from "./devices.ts";
import { DeviceRefused } from "./platform.ts";
import { FakePlatform, phone, pixel, roomy, tablet } from "./test-platform.ts";

const app = "com.example.pantry";
const minute = 60_000;

async function setup(...running: Device[]) {
  const platform = new FakePlatform();
  const emulators = platform.addEmulators(...running);
  const clock = new TestClock();
  const devices = new Devices({
    ...roomy(),
    platform,
    clock,
    log: () => {},
    isWorking: () => true,
  });
  const folder = mkdtempSync(join(tmpdir(), "ws-opens-"));
  const file = join(folder, "app.apk");
  writeFileSync(file, "the app");
  onTestFinished(async () => {
    await devices.stop();
    rmSync(folder, { recursive: true });
  });
  let last: DeviceList = { tools: "ready", devices: [] };
  const { list } = devices.follow((next) => (last = next));
  last = await list;
  const build: StoredBuild = { id: "build-1", session: "one", app, size: 7, file };
  const row = (id: string) => last.devices.find((device) => device.id === id);
  const reaches = (id: string, state: string) =>
    expect.poll(() => row(id)?.build?.state).toBe(state);
  const { opens } = devices;
  return { platform, emulators, devices, opens, clock, build, row, reaches };
}

const second: Device = { ...pixel, id: "emulator-5556", name: "Small phone" };

describe("a build", () => {
  test("is installed and opened on the emulator that runs", async () => {
    const { opens, build, row, reaches, platform } = await setup(pixel);
    expect(await opens.open(build)).toBe(pixel.id);
    await reaches(pixel.id, "open");
    expect(row(pixel.id)?.build).toEqual({ id: build.id, state: "open", seq: 1 });
    expect(platform.installed.map(String)).toEqual(["the app"]);
    expect(platform.opened).toEqual([{ app, isFresh: true }]);
  });

  test("starts an emulator when none runs, and waits until it is ready", async () => {
    const { opens, build, row, reaches, emulators, platform } = await setup();
    const id = await opens.open(build);
    expect(row(id)).toMatchObject({ state: "starting", build: { state: "starting" } });
    expect(platform.installed).toEqual([]);
    emulators.boot(id);
    await reaches(id, "open");
    expect(row(id)?.build).toMatchObject({ seq: 1 });
    await opens.open(build, id);
    await reaches(id, "open");
    expect(row(id)?.build).toMatchObject({ seq: 2 });
  });

  test("fails before connecting to install a build removed while the emulator starts", async () => {
    const { opens, build, row, reaches, emulators, platform, clock } = await setup();
    const fake = new FakeAdb();
    const port = await fake.listen();
    const home = dirname(build.file);
    const android = new Android({
      environment: async () => ({ ANDROID_ADB_SERVER_PORT: String(port), PATH: "" }),
      home,
      clock,
      log: () => {},
      notes: roomy().notes,
      ownAvds: join(home, "emulators"),
      ownTools: join(home, "tools"),
      computer: { problem: async () => undefined, isSlow: false, freeDisk: async () => Infinity },
    });
    const stop = android.watch(() => {});
    const connect = vi.spyOn(Adb.prototype, "device").mockImplementation(async () => {
      await delay(100);
      throw new Error("Disconnected");
    });
    onTestFinished(async () => {
      connect.mockRestore();
      stop();
      await fake.close();
    });
    await expect.poll(() => fake.trackers).toBe(1);
    platform.install = (device, file) =>
      android.install(device, file, build.size, new AbortController().signal);
    const id = await opens.open(build);
    rmSync(build.file);
    emulators.boot(id);
    await reaches(id, "failed");
    expect(row(id)?.build?.problem).toBe("This build is not kept any more.");
    expect(connect).not.toHaveBeenCalled();
  });

  test("goes where the agent of its session works, and not where another one does", async () => {
    const signal = new AbortController().signal;
    const { opens, build, devices } = await setup(pixel, second);
    const uses = (id: string, session: string) =>
      devices.uses.run(id, session, "tap", signal, () => Promise.resolve());
    await uses(pixel.id, "two");
    expect(await opens.open(build)).toBe(second.id);
    await uses(second.id, "two").catch(() => {});
    devices.uses.giveBack(pixel.id);
    expect(await opens.open(build, pixel.id)).toBe(pixel.id);
  });

  test("goes to a real phone only when it is named or there is nothing else", async () => {
    const { opens, build } = await setup(phone, pixel);
    expect(await opens.open(build)).toBe(pixel.id);
    expect(await opens.open(build, phone.id)).toBe(phone.id);
    const only = await setup(phone);
    only.emulators.found = { problem: "kvm-missing" };
    only.platform.tell();
    expect(await only.opens.open(build)).toBe(phone.id);
  });

  test("is refused where nothing can open it", async () => {
    const { opens, build, platform } = await setup();
    await expect(opens.open(build, "emulator-1")).rejects.toThrow("cannot open it now");
    platform.devices = [];
    platform.tell();
    await expect(opens.open(build)).rejects.toThrow("There is no device yet");
  });

  test("makes the agent wait, as the person uses the device then", async () => {
    const { opens, build, devices, reaches, row } = await setup(pixel);
    const signal = new AbortController().signal;
    await devices.uses.run(pixel.id, "one", "tap", signal, () => Promise.resolve());
    await opens.open(build);
    await reaches(pixel.id, "open");
    expect(row(pixel.id)?.use?.person).toEqual({});
  });

  test("keeps a key press waiting through installation and for 30 seconds after launch", async () => {
    const { opens, build, devices, reaches, platform, clock } = await setup(pixel);
    let finish = () => {};
    const installing = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const install = platform.install.bind(platform);
    platform.install = async (device, file) => {
      await install(device, file);
      await installing;
    };
    await opens.open(build);
    await expect.poll(() => platform.installed).toHaveLength(1);
    const signal = new AbortController().signal;
    const key = devices.uses.run(pixel.id, build.session, "key", signal, () =>
      platform.act(pixel.id, { type: "key", key: "back" }),
    );
    await delay(0);
    clock.advance(31_000);
    await delay(0);
    finish();
    expect(platform.done).toEqual([]);
    await reaches(pixel.id, "open");
    clock.advance(29_000);
    await delay(0);
    expect(platform.done).toEqual([]);
    clock.advance(1_000);
    await key;
    expect(platform.done).toEqual([{ device: pixel.id, action: { type: "key", key: "back" } }]);
  });

  test("giving back the latest build does not wait for a cancelled launch", async () => {
    const { opens, build, devices, platform, reaches } = await setup(pixel);
    let finish = () => {};
    const first = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const launch = vi.spyOn(platform, "open").mockReturnValueOnce(first);
    await opens.open(build, pixel.id);
    await expect.poll(() => launch.mock.calls).toHaveLength(1);
    await opens.open({ ...build, id: "build-2" }, pixel.id);
    await reaches(pixel.id, "open");
    const signal = new AbortController().signal;
    const key = devices.uses.run(pixel.id, build.session, "key", signal, () =>
      platform.act(pixel.id, { type: "key", key: "back" }),
    );
    await delay(0);
    expect(platform.done).toEqual([]);
    devices.uses.giveBack(pixel.id);
    await delay(0);
    expect(platform.done).toHaveLength(1);
    finish();
    await key;
  });

  test("releases the device without a countdown when cancelled during launch", async () => {
    const { opens, build, devices, platform, row } = await setup(pixel);
    const signal = new AbortController().signal;
    await devices.uses.run(pixel.id, build.session, "tap", signal, () => Promise.resolve());
    platform.open = async () => {
      opens.stop();
    };
    await opens.open(build);
    await expect.poll(() => row(pixel.id)?.build).toBeUndefined();
    expect(row(pixel.id)?.use?.person).toBeUndefined();
  });

  test("tells the person why it was not installed", async () => {
    const { opens, build, row, reaches, platform, devices } = await setup(pixel);
    const signal = new AbortController().signal;
    await devices.uses.run(pixel.id, build.session, "tap", signal, () => Promise.resolve());
    platform.install = () => Promise.reject(new DeviceRefused("The device has too little space."));
    await opens.open(build);
    await reaches(pixel.id, "failed");
    expect(row(pixel.id)?.build?.problem).toBe("The device has too little space.");
    expect(row(pixel.id)?.use?.person).toBeUndefined();
    platform.install = () => Promise.reject(new Error("adb: 192.168.0.7 is gone"));
    await opens.open(build);
    await expect.poll(() => row(pixel.id)?.build?.problem).toBe("The device did not answer.");
  });

  test("reports a failed start when the emulator was already starting", async () => {
    const { devices, opens, build, emulators, reaches, row } = await setup();
    const { device } = await devices.starts.start(tablet.id);
    await opens.open(build, device);
    await reaches(device, "starting");
    emulators.end(device);
    await reaches(tablet.id, "failed");
    expect(row(tablet.id)?.build).toMatchObject({
      id: build.id,
      problem: "The device did not start.",
    });
  });

  test("fails on the emulator that did not start, or that takes too long", async () => {
    const { opens, build, reaches, emulators, clock } = await setup();
    const first = await opens.open(build);
    await reaches(first, "starting");
    emulators.end(first);
    await reaches(tablet.id, "failed");
    const id = await opens.open(build);
    clock.advance(5 * minute);
    await reaches(id, "failed");
  });

  test("waits for room, and is forgotten when the person ends the wait", async () => {
    const { opens, build, row, devices } = await setup(pixel);
    expect(await opens.open(build, tablet.id)).toBe(tablet.id);
    expect(row(tablet.id)).toMatchObject({ waitsFor: pixel.id, build: { state: "starting" } });
    await devices.starts.stop(tablet.id);
    await expect.poll(() => row(tablet.id)?.build).toBeUndefined();
  });

  test.each([false, true])(
    "opens only the last build during launch (running ID visible: %s)",
    async (visible) => {
      const { opens, build, row, emulators, platform, reaches } = await setup();
      const start = emulators.start.bind(emulators);
      let launch = () => {};
      const waiting = new Promise<void>((resolve) => {
        launch = resolve;
      });
      emulators.start = async (device) => {
        if (!visible) await waiting;
        const running = await start(device);
        if (visible) await waiting;
        return running;
      };
      const first = opens.open(build, tablet.id);
      if (visible) await expect.poll(() => platform.devices[0]?.state).toBe("starting");
      else await reaches(tablet.id, "starting");
      await opens.open(
        { ...build, id: "build-2", app: "com.example.other" },
        platform.devices[0]!.id,
      );
      launch();
      const id = await first;
      emulators.boot(id);
      expect(row(id)?.build).toMatchObject({ id: "build-2", seq: 2 });
      await reaches(id, "open");
      expect(platform.installed).toHaveLength(1);
      expect(platform.opened).toEqual([{ app: "com.example.other", isFresh: true }]);
    },
  );

  test("gives its place to the one that is opened after it", async () => {
    const { opens, build, row, emulators, platform, reaches } = await setup();
    const id = await opens.open(build);
    expect(await opens.open({ ...build, id: "build-2" }, id)).toBe(id);
    emulators.boot(id);
    await reaches(id, "open");
    expect(row(id)?.build?.id).toBe("build-2");
    expect(platform.installed).toHaveLength(1);
  });

  test("is not what a device shows any more once it stopped or an agent installed another", async () => {
    const { opens, build, row, emulators, reaches } = await setup(pixel);
    await opens.open(build);
    await reaches(pixel.id, "open");
    opens.forget(pixel.id);
    expect(row(pixel.id)?.build).toBeUndefined();
    await opens.open(build);
    await reaches(pixel.id, "open");
    emulators.end(pixel.id);
    expect(row(`avd:${pixel.name}`)?.build).toBeUndefined();
  });
});
