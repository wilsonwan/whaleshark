import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Device } from "@whaleshark/protocol";
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import { until } from "../terminals/test-terminals.ts";
import { systemSessionClock } from "../timeline.ts";
import { Android } from "./android.ts";
import { kvmProblem, type EmulatorComputer } from "./android-emulators.ts";
import type { FoundEmulators } from "./platform.ts";
import { FakeAdb } from "./test-adb.ts";
import { ForgottenNotes } from "./test-platform.ts";

async function setup(program: string, options: Partial<EmulatorComputer> = {}) {
  const home = mkdtempSync(join(tmpdir(), "ws-emulators-"));
  const adb = new FakeAdb();
  const port = await adb.listen();
  const tools = join(home, "Android", "Sdk", "emulator");
  const avd = join(home, ".android", "avd", "Pixel_9.avd");
  mkdirSync(tools, { recursive: true });
  mkdirSync(avd, { recursive: true });
  const calls = join(home, "calls");
  writeFileSync(join(tools, "emulator"), `#!/bin/sh\necho "$@" >> "${calls}"\n${program}\n`);
  chmodSync(join(tools, "emulator"), 0o755);
  writeFileSync(join(avd, "config.ini"), "image.sysdir.1=system-images/android-37/x/\n");
  writeFileSync(`${avd.slice(0, -4)}.ini`, "");
  const notes = new ForgottenNotes();
  const logs: string[] = [];
  const android = new Android({
    environment: async () => ({ ANDROID_ADB_SERVER_PORT: String(port), PATH: process.env.PATH }),
    home,
    clock: systemSessionClock,
    log: (line) => logs.push(line),
    notes,
    computer: {
      problem: async () => undefined,
      graphics: ["swangle", "host"],
      isSlow: false,
      ...options,
    },
  });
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
  const lines = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []);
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
    adb,
    notes,
    logs,
    told,
    lines,
    boot,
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
    expect(found()).toEqual({});
    const id = await android.emulators.start(off.id);
    expect(id).toMatch(/^emulator-55[5-8][02468]$/);
    expect(first()).toEqual({ ...off, id, state: "starting" });
    await until(() => lines().length > 0, "the program");
    expect(lines()).toEqual([
      `-avd Pixel_9 -port ${id.slice(9)} -gpu swangle -no-window -no-audio -no-boot-anim -no-metrics -no-snapshot`,
    ]);
    boot(id);
    await until(() => first()?.state === "ready", "the system");
    adb.set({ serial: id, state: "offline" });
    await until(() => first()?.state === "starting", "adb");
    const stopped = android.emulators.stop(id);
    expect(first()).toEqual({ ...off, id, isStopping: true });
    await android.emulators.close();
    await stopped;
    expect(first()).toEqual(off);
    expect(notes.values.graphics).toBeUndefined();
    expect(logs).toEqual([]);
  });

  test("take the other way to draw when one crashes, and remember it", async () => {
    const { android, lines, notes, first, logs, boot, told } = await setup(
      'case "$*" in *swangle*) kill -SEGV $$;; *) exec sleep 30;; esac',
    );
    const id = await android.emulators.start(off.id);
    await until(() => lines().length === 2, "the second try");
    expect(lines()[1]).toContain(`-port ${id.slice(9)} -gpu host`);
    expect(notes.values.graphics).toBe("host");
    expect(logs).toEqual(["An emulator with the graphics swangle ended by itself: SIGSEGV"]);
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
    expect(notes.values.graphics).toBeUndefined();
    await android.emulators.start(off.id);
    expect(first()?.failure).toBeUndefined();
  });

  test("of others are shut down from inside", async () => {
    const { android, adb, boot, first } = await setup("exit 1");
    boot("emulator-5580", () => adb.set());
    await until(() => first()?.state === "ready", "the emulator of somebody else");
    expect(first()).toEqual({ ...off, id: "emulator-5580", state: "ready" });
    await android.emulators.stop("emulator-5580");
    expect(first()).toEqual(off);
  });

  test("say what keeps them from running", async () => {
    const { found, android } = await setup("exit 1", {
      problem: async () => "kvm-closed",
      isSlow: true,
    });
    expect(found()).toEqual({ problem: "kvm-closed", isSlow: true });
    await expect(android.emulators.start("avd:None")).rejects.toThrow("not there any more");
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
