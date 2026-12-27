import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Device } from "@whaleshark/protocol";
import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { until } from "../terminals/test-terminals.ts";
import { systemSessionClock } from "../timeline.ts";
import { Android } from "./android.ts";
import { kvmProblem, type EmulatorComputer } from "./android-emulators.ts";
import type { FoundEmulators } from "./platform.ts";
import { Devices } from "./devices.ts";
import { FakeAdb } from "./test-adb.ts";
import { ForgottenNotes, roomy } from "./test-platform.ts";

const disk = vi.hoisted(() => ({ failure: "" }));

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async rename(...args: Parameters<typeof fs.rename>) {
      if (
        disk.failure === "rename" &&
        (String(args[1]).endsWith("whaleshark.json") || String(args[1]).endsWith(".avd"))
      ) {
        disk.failure = "";
        throw Object.assign(new Error("No space left"), { code: "ENOSPC" });
      }
      await fs.rename(...args);
    },
    async writeFile(...args: Parameters<typeof fs.writeFile>) {
      if (
        disk.failure === "write" &&
        typeof args[0] === "string" &&
        args[0].endsWith("whaleshark.json")
      ) {
        await fs.writeFile(args[0], "");
        throw Object.assign(new Error("No space left"), { code: "ENOSPC" });
      }
      await fs.writeFile(...args);
    },
  };
});

const abi = process.arch === "arm64" ? "arm64-v8a" : "x86_64";

async function setup(program: string, options: Partial<EmulatorComputer> = {}) {
  const home = mkdtempSync(join(tmpdir(), "ws-emulators-"));
  const adb = new FakeAdb();
  const port = await adb.listen();
  const tools = join(home, "Android", "Sdk", "emulator");
  const avd = join(home, ".android", "avd", "Pixel_9.avd");
  mkdirSync(tools, { recursive: true });
  mkdirSync(avd, { recursive: true });
  const calls = join(home, "calls");
  writeFileSync(
    join(tools, "emulator"),
    `#!/bin/sh\necho "$@" >> "${calls}"\necho "$ANDROID_AVD_HOME" >> "${calls}-home"\n${program}\n`,
  );
  chmodSync(join(tools, "emulator"), 0o755);
  writeFileSync(join(avd, "config.ini"), "image.sysdir.1=system-images/android-37/x/\n");
  writeFileSync(`${avd.slice(0, -4)}.ini`, "");
  for (const image of [
    "android-37.0/google_apis",
    "android-36/google_apis_playstore",
    "android-36/default",
    "android-36/android-wear",
    "android-Next/google_apis",
  ]) {
    const path = join(home, "Android", "Sdk", "system-images", image, abi);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "system.img"), "");
  }
  const notes = new ForgottenNotes();
  const logs: string[] = [];
  const makeAndroid = () =>
    new Android({
      environment: async () => ({ ANDROID_ADB_SERVER_PORT: String(port), PATH: process.env.PATH }),
      home,
      clock: systemSessionClock,
      log: (line) => logs.push(line),
      notes,
      ownAvds: join(home, "own"),
      ownTools: join(home, "tools"),
      computer: {
        problem: async () => undefined,
        isSlow: false,
        freeDisk: async () => Infinity,
        ...options,
      },
    });
  const android = makeAndroid();
  let devices: readonly Device[] = [];
  let found: FoundEmulators | undefined;
  const told: Device[] = [];
  const stop = android.watch((_tools, next, emulators) => {
    devices = next;
    found = emulators;
    told.push(...next);
  });
  onTestFinished(async () => {
    stop();
    await android.emulators.close();
    await adb.close();
    rmSync(home, { recursive: true });
  });
  await until(() => devices.length > 0, "the first list");
  const lines = () =>
    existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : [];
  /** Lets adb find the device, whose system is up. */
  const boot = (serial: string, onPowerOff: () => void = () => {}) =>
    adb.set({
      serial,
      state: "device",
      shell(command) {
        if (command === "reboot -p") onPowerOff();
        return command.startsWith("getprop") ? "Pixel_9\n17\n1\n" : "";
      },
    });
  return {
    android,
    stop,
    makeAndroid,
    adb,
    notes,
    logs,
    told,
    lines,
    boot,
    home,
    own: () => devices.find(({ settings }) => settings),
    first: () => devices[0],
    found: () => found,
  };
}

const off = {
  id: "avd:Pixel_9",
  name: "Pixel 9",
  kind: "emulator",
  platform: "android",
  version: "17",
  state: "off",
};

describe("the emulators of a computer", () => {
  test("start without a window, sound, animation or numbers for others, and stop", async () => {
    const { android, adb, lines, first, boot, found, notes, logs } = await setup("exec sleep 30");
    expect(first()).toEqual(off);
    expect(found()).toEqual({ versions: ["17", "16"], hasMoreVersions: true });
    const id = await android.emulators.start(off.id);
    expect(id).toMatch(/^emulator-55[5-8][02468]$/);
    expect(first()).toEqual({ ...off, offId: off.id, id, state: "starting" });
    await until(() => lines().length > 0, "the program");
    expect(lines()).toEqual([
      `-avd Pixel_9 -port ${id.slice(9)} -gpu host -no-window -no-audio -no-boot-anim -no-metrics -no-snapshot`,
    ]);
    boot(id);
    await until(() => first()?.state === "ready", "the system");
    adb.set({ serial: id, state: "offline" });
    await until(() => first()?.state === "starting", "adb");
    const stopped = android.emulators.stop(id);
    expect(first()).toEqual({ ...off, offId: off.id, id, isStopping: true });
    await android.emulators.close();
    await stopped;
    expect(first()).toEqual(off);
    expect(notes.values.hostCrash).toBeUndefined();
    expect(logs).toEqual([]);
  });

  test("take the other way to draw when one crashes, and remember it", async () => {
    const { android, lines, notes, first, logs, boot, told } = await setup(
      'case "$*" in *"-gpu host"*) kill -SEGV $$;; *) exec sleep 30;; esac',
    );
    const id = await android.emulators.start(off.id);
    await until(() => lines().length === 2, "the second try");
    expect(lines()[1]).toContain(`-port ${id.slice(9)} -gpu swangle`);
    expect(notes.values.hostCrash).toBeDefined();
    expect(logs).toEqual(["An emulator with the graphics host ended by itself: SIGSEGV"]);
    boot(id);
    await until(() => first()?.state === "ready", "the system");
    expect(told.some(({ failure }) => failure)).toBe(false);
  });

  test("end with the server, also one that does not listen", async () => {
    const { android, lines, first } = await setup('trap "" TERM; while :; do sleep 0.05; done');
    await android.emulators.start(off.id);
    await until(() => lines().length > 0, "the program");
    await android.emulators.close();
    expect(first()).toEqual(off);
  });

  test("say that a start failed, until the next one", async () => {
    const { android, lines, first, notes } = await setup("exit 1");
    await android.emulators.start(off.id);
    await until(() => first()?.state === "off", "the end");
    expect(first()).toEqual({ ...off, failure: "start" });
    expect(lines()).toHaveLength(1);
    expect(notes.values.hostCrash).toBeUndefined();
    await android.emulators.start(off.id);
    expect(first()?.failure).toBeUndefined();
  });

  test("of others are shut down from inside", async () => {
    const { android, adb, boot, first } = await setup("exit 1");
    boot("emulator-5580", () => adb.set());
    await until(() => first()?.state === "ready", "the emulator of somebody else");
    expect(first()).toEqual({ ...off, offId: off.id, id: "emulator-5580", state: "ready" });
    await android.emulators.stop("emulator-5580");
    expect(first()).toEqual(off);
  });

  test("say that they crashed, also when that is only about to show", async () => {
    const { android, first, boot, home } = await setup(
      'while [ ! -e "$0-crash" ]; do sleep 0.02; done; kill -SEGV $$',
    );
    const { emulators } = android;
    const id = await emulators.start(off.id);
    boot(id);
    await until(() => first()?.state === "ready", "the system");
    expect(await emulators.hasCrashed(id, 0)).toBe(false);
    writeFileSync(join(home, "Android", "Sdk", "emulator", "emulator-crash"), "");
    expect(await emulators.hasCrashed(id, 4_000)).toBe(true);
    expect(first()).toEqual({ ...off, failure: "run" });
  });

  test("say what keeps them from running", async () => {
    const { found, android } = await setup("exit 1", {
      problem: async () => "kvm-closed",
      isSlow: true,
    });
    expect(found()).toMatchObject({ problem: "kvm-closed", isSlow: true });
    await expect(android.emulators.start("avd:None")).rejects.toThrow("not there any more");
  });
});

describe("an emulator of the server's own", () => {
  const settings = { size: "phone", version: "17" } as const;

  async function managed(program: string) {
    const { android, stop, adb, home } = await setup(program);
    stop();
    const devices = new Devices({
      ...roomy(),
      platform: android,
      clock: systemSessionClock,
      log: () => {},
      isWorking: () => false,
    });
    onTestFinished(() => devices.stop());
    await devices.follow().list;
    return { devices, starts: devices.starts, android, adb, home };
  }

  test("a tracker restart keeps the slot of an Android Studio emulator", async () => {
    const { devices, starts, adb, android } = await managed("exec sleep 30");
    const id = await starts.create(settings);
    adb.set({ serial: "emulator-5580", state: "device", shell: () => "Pixel_9\n17\n1\n" });
    const ready = async () =>
      (await devices.list()).devices.some(
        (row) => row.id === "emulator-5580" && row.state === "ready",
      );
    await expect.poll(ready).toBe(true);
    await starts.start(id);
    adb.disconnectTrackers();
    await expect.poll(() => adb.trackers).toBe(0);
    await expect.poll(() => adb.trackers, { timeout: 10_000 }).toBe(1);
    await expect.poll(ready).toBe(true);
    expect(android.emulators.own).toHaveLength(0);
    expect(starts.blocker(id)?.id).toBe("emulator-5580");
  });

  test.each(["delete", "change"])(
    "a late %s cannot reach another emulator on the same port",
    async (action) => {
      const { devices, starts, android, adb } = await managed("exec sleep 30");
      const first = await starts.create(settings);
      const second = await starts.create({ ...settings, size: "tablet" });
      const { device } = await starts.start(first);
      const serial = android.emulators.own[0]!.serial;
      await starts.stop(device);
      const next = await starts.start(second);
      expect(android.emulators.own[0]!.serial).toBe(serial);
      await expect(
        action === "delete" ? starts.delete(device) : starts.change(device, settings),
      ).rejects.toThrow("not there");
      expect(android.emulators.offIdOf(next.device)).toBe(second);
      adb.set({
        serial,
        state: "device",
        shell: (command) =>
          command.startsWith("getprop") ? `${second.slice(4)}\n17\n1\n` : "picture",
      });
      await expect
        .poll(
          async () => (await devices.list()).devices.find((row) => row.id === next.device)?.state,
        )
        .toBe("ready");
      expect(String(await android.picture(next.device))).toBe("picture");
      await expect(android.picture(device)).rejects.toThrow("not connected");
    },
  );

  test("a stale memory change leaves the new Android and its data alone", async () => {
    const { devices, home, starts } = await managed("exit 1");
    const old = { ...settings, version: "16" };
    const id = await starts.create(old);
    await starts.change(id, settings, old);
    const data = join(home, "own", `${id.slice(4)}.avd`, "userdata-qemu.img");
    writeFileSync(data, "apps");
    await expect(starts.change(id, { ...old, memory: 4 }, old)).rejects.toThrow("settings");
    expect(readFileSync(data, "utf8")).toBe("apps");
    expect((await devices.list()).devices.find((row) => row.id === id)?.settings).toEqual(settings);
  });

  test("does not spawn when cancelled while finding a port", async () => {
    const { android, home } = await setup("exec sleep 30");
    const controller = new AbortController();
    const started = android.emulators.start(off.id, controller.signal);
    controller.abort();
    await expect(started).rejects.toThrow();
    expect(existsSync(join(home, "calls-home"))).toBe(false);
  });

  test("is made beside those of the person, and starts from its own folder", async () => {
    const { android, own, home } = await setup("exec sleep 30");
    const { emulators } = android;
    const id = await emulators.create(settings);
    expect(own()).toEqual({ ...off, id, name: "Phone", settings });
    const files = join(home, "own", `${id.slice(4)}.avd`);
    const config = readFileSync(join(files, "config.ini"), "utf8");
    expect(config).toContain("hw.lcd.width=1080\nhw.lcd.height=2400\nhw.lcd.density=420\n");
    expect(config).toContain(`image.sysdir.1=system-images/android-37.0/google_apis/${abi}/\n`);
    expect(readdirSync(join(home, ".android", "avd"))).toEqual(["Pixel_9.avd", "Pixel_9.ini"]);
    const running = await emulators.start(id);
    expect(emulators.offIdOf(running)).toBe(id);
    expect(own()).toEqual({
      ...off,
      offId: id,
      id: running,
      name: "Phone",
      state: "starting",
      settings,
    });
    const calls = join(home, "calls-home");
    await until(() => existsSync(calls) && !!readFileSync(calls, "utf8"), "the program");
    expect(readFileSync(calls, "utf8")).toBe(`${join(home, "own")}\n`);
    await expect(emulators.change(id, settings)).rejects.toThrow("runs");
    await expect(emulators.delete(id)).rejects.toThrow("runs");
  });

  test.each([
    ["write", "17"],
    ["rename", "17"],
    ["rename", "16"],
  ])(
    "a full disk during settings %s for Android %s leaves the original emulator usable after restart",
    async (failure, version) => {
      const { android, makeAndroid, home } = await setup("exit 1");
      const id = await android.emulators.create(settings);
      const name = id.slice(4);
      const files = join(home, "own", `${name}.avd`);
      const config = () => readFileSync(join(files, "config.ini"), "utf8");
      const before = config();
      writeFileSync(join(files, "userdata-qemu.img"), "apps");
      disk.failure = failure;
      try {
        await expect(
          android.emulators.change(id, { ...settings, version, memory: 6 }),
        ).rejects.toMatchObject({ code: "ENOSPC" });
      } finally {
        disk.failure = "";
      }
      const { emulators } = makeAndroid();
      await emulators.look();
      expect(emulators.avds.find((avd) => avd.name === name)?.settings).toEqual(settings);
      expect(config()).toBe(before);
      expect(readFileSync(join(files, "userdata-qemu.img"), "utf8")).toBe("apps");
      expect(readdirSync(files).sort()).toEqual([
        "config.ini",
        "userdata-qemu.img",
        "whaleshark.json",
      ]);
      await emulators.change(id, { ...settings, memory: 6 });
      await emulators.delete(id);
      expect(readdirSync(join(home, "own"))).toEqual([]);
    },
  );

  test("changes, is emptied for another Android, and is deleted", async () => {
    const { android, own, home } = await setup("exec sleep 30");
    const { emulators } = android;
    const id = await emulators.create(settings);
    const files = join(home, "own", `${id.slice(4)}.avd`);
    writeFileSync(join(files, "userdata-qemu.img"), "apps");
    mkdirSync(join(files, "snapshots"));
    const larger = { ...settings, size: "tablet", memory: 6 } as const;
    await emulators.change(id, larger);
    expect(own()).toMatchObject({ id, name: "Tablet", settings: larger });
    expect(emulators.memoryFor(id)).toBe(8 * 1024 ** 3);
    expect(readdirSync(files)).toContain("userdata-qemu.img");
    await emulators.change(id, { ...larger, version: "16" });
    expect(own()).toMatchObject({ id, name: "Tablet", version: "16" });
    expect(readdirSync(files).sort()).toEqual(["config.ini", "whaleshark.json"]);
    await emulators.delete(id);
    expect(own()).toBeUndefined();
    expect(readdirSync(join(home, "own"))).toEqual([]);
  });

  test("has a name of its own, and an Android that is there", async () => {
    const { android } = await setup("exit 1");
    const { emulators } = android;
    for (let made = 0; made < 2; made++) await emulators.create(settings);
    expect(emulators.avds.map(({ title }) => title).sort()).toEqual([
      "Phone",
      "Phone 2",
      "Pixel 9",
    ]);
    await expect(emulators.create({ ...settings, version: "15" })).rejects.toThrow(
      "does not have Android 15",
    );
  });

  test("is not made when it would fill the disk", async () => {
    const { android, own, home } = await setup("exit 1", { freeDisk: async () => 7 * 1024 ** 3 });
    await expect(android.emulators.create(settings)).rejects.toThrow("8 GB of free space");
    expect(own()).toBeUndefined();
    expect(readdirSync(join(home, "own"))).toEqual([]);
  });

  test("is the only one that is changed or deleted", async () => {
    const { android, first } = await setup("exit 1");
    const refusal = "Whaleshark did not make this emulator";
    await expect(android.emulators.change(off.id, settings)).rejects.toThrow(refusal);
    await expect(android.emulators.delete(off.id)).rejects.toThrow(refusal);
    expect(first()).toEqual(off);
  });
});

test("Linux says whether the person may run emulators", async () => {
  expect(await kvmProblem("/nowhere/kvm")).toBe("kvm-missing");
  const folder = mkdtempSync(join(tmpdir(), "ws-kvm-"));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  const kvm = join(folder, "kvm");
  writeFileSync(kvm, "");
  expect(await kvmProblem(kvm)).toBeUndefined();
  chmodSync(kvm, 0o000);
  if (process.getuid?.() !== 0) expect(await kvmProblem(kvm)).toBe("kvm-closed");
});
