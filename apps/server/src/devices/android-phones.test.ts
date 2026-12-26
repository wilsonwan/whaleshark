import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Device } from "@whaleshark/protocol";
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import { until } from "../terminals/test-terminals.ts";
import { systemSessionClock } from "../timeline.ts";
import { Android } from "./android.ts";
import { readDetails } from "./android-details.ts";
import { FakeAdb, type FakeDevice } from "./test-adb.ts";
import { ForgottenNotes } from "./test-platform.ts";

const boot = "0b9c1f3e-5d2a-4c7b-8e6f-1a2b3c4d5e6f";
const details = (serial: string, ...titles: string[]) =>
  ["", "17", "1", serial, "google", "Pixel 6", ...titles, "", "", ""]
    .slice(0, 9)
    .concat("nosdcard", boot, "")
    .join("\n");

/** A phone with the settings and the screen of Android. */
class FakePhone {
  settings = { accelerometer_rotation: "1", user_rotation: "0" };
  isOn = true;
  isLocked = false;
  readonly keys: string[] = [];

  shell = (command: string): string => {
    if (command.startsWith("getprop")) return details("0A1B2C");
    for (const [, name, value] of command.matchAll(/settings put system (\w+) (\d)/g))
      if (!command.startsWith("[") || this.settings.accelerometer_rotation !== "1")
        this.settings[name as keyof typeof this.settings] = value!;
    if (command.startsWith("on=")) {
      if (!this.isOn && !this.isLocked && command.includes("keyevent 224")) this.isOn = true;
      else if (!this.isOn && !this.isLocked) return "off\ndeviceLocked=0\n";
      return `deviceLocked=${this.isLocked ? 1 : 0}\n`;
    }
    if (command.startsWith("input")) this.keys.push(command);
    const { accelerometer_rotation, user_rotation } = this.settings;
    const size = user_rotation === "1" ? "2400x1080" : "1080x2400";
    const display = `Display: mDisplayId=0\n init=1080x2400 420dpi cur=${size}\n`;
    return command.startsWith("settings get")
      ? `${accelerometer_rotation}\n${user_rotation}\n${display}`
      : display;
  };
}

async function setup(...devices: FakeDevice[]) {
  const folder = mkdtempSync(join(tmpdir(), "ws-phones-"));
  const adb = new FakeAdb();
  const port = await adb.listen();
  adb.set(...devices);
  const notes = new ForgottenNotes();
  const platform = new Android({
    environment: async () => ({ ANDROID_ADB_SERVER_PORT: String(port), PATH: "" }),
    home: folder,
    clock: systemSessionClock,
    log: () => {},
    notes,
    ownAvds: join(folder, "emulators"),
    ownTools: join(folder, "tools"),
    computer: { problem: async () => undefined, isSlow: false, freeDisk: async () => Infinity },
  });
  let listed: readonly Device[] | undefined;
  const stop = platform.watch((_tools, found) => (listed = found));
  onTestFinished(async () => {
    stop();
    await adb.close();
    rmSync(folder, { recursive: true });
  });
  await until(() => listed !== undefined, "the first list");
  return { adb, platform, notes, list: () => listed! };
}

const cable = "0A1B2C";
const network = "adb-0A1B2C-x1Y2z3._adb-tls-connect._tcp";

describe("the phones of a computer", () => {
  test("are one row each, by cable when there is one, under an id that hides the number", async () => {
    const phone = new FakePhone();
    const { shell } = phone;
    const { adb, list } = await setup(
      { serial: network, state: "device", shell },
      { serial: cable, state: "device", shell },
    );
    const [first] = list();
    expect(list()).toEqual([
      {
        id: expect.stringMatching(/^phone-[0-9a-f]{10}$/) as string,
        name: "Pixel 6",
        kind: "phone",
        platform: "android",
        version: "17",
        state: "ready",
        connection: "cable",
        mark: "35c35ed6521f701b71455adb2b7fff8b",
      },
    ]);
    adb.set({ serial: network, state: "device", shell });
    await until(() => list()[0]?.connection === "wifi", "the phone without its cable");
    expect(list()).toEqual([{ ...first, connection: "wifi" }]);
  });

  test("forget the old phone when another uses its adb address", async () => {
    const { adb, list, platform } = await setup({
      serial: network,
      state: "device",
      shell: new FakePhone().shell,
    });
    const old = list()[0]!.id;
    adb.set();
    await until(() => !list().length, "disconnection");
    adb.set({ serial: network, state: "device", shell: () => details("another") });
    await until(() => list()[0]?.state === "ready", "another phone");
    expect(list()[0]?.id).not.toBe(old);
    await expect(platform.picture(old)).rejects.toThrow("not connected");
  });

  test("say that they are a tablet, or that Linux keeps them from the server", async () => {
    const tablet = details("T1").replace("nosdcard", "tablet,nosdcard");
    const { list } = await setup(
      { serial: "T1", state: "device", shell: () => tablet },
      { serial: "U1", state: "no permissions (missing udev rules?); see [http://localhost]" },
    );
    const phone = { state: "offline", connection: "cable", problem: "usb-rules" };
    expect(list()).toEqual([
      expect.objectContaining({ name: "Phone", ...phone }),
      expect.objectContaining({ name: "Pixel 6", state: "ready", isTablet: true }),
    ]);
  });

  test("say what keeps them from use before the person allows it", async () => {
    const { adb, list } = await setup({ serial: cable, state: "unauthorized" });
    const [row] = list();
    expect(row).toMatchObject({ name: "Phone", state: "unauthorized", connection: "cable" });
    adb.set({ serial: cable, state: "device", shell: new FakePhone().shell });
    await until(() => list()[0]?.state === "ready", "the phone");
    expect(list()).toMatchObject([{ id: row!.id, name: "Pixel 6" }]);
    adb.set({ serial: cable, state: "offline" });
    await until(() => list()[0]?.state === "offline", "the end");
  });

  test("turn to the other side, and get back how they turn", async () => {
    const phone = new FakePhone();
    const { list, platform, notes } = await setup({
      serial: cable,
      state: "device",
      shell: phone.shell,
    });
    const { id } = list()[0]!;
    const before = { ...phone.settings };
    await platform.act(id, { type: "rotate" });
    expect(phone.settings).toEqual({ accelerometer_rotation: "0", user_rotation: "1" });
    await platform.act(id, { type: "rotate" });
    expect(phone.settings).toEqual({ accelerometer_rotation: "0", user_rotation: "0" });
    await platform.phones.putBack(id);
    expect(phone.settings).toEqual(before);
    expect(notes.values.turned).toEqual({});
  });

  test("keep what the person set on the phone in the meantime", async () => {
    const phone = new FakePhone();
    phone.settings = { accelerometer_rotation: "0", user_rotation: "0" };
    const { list, platform } = await setup({ serial: cable, state: "device", shell: phone.shell });
    const { id } = list()[0]!;
    await platform.act(id, { type: "rotate" });
    phone.settings.accelerometer_rotation = "1";
    await platform.phones.putBack(id);
    expect(phone.settings.accelerometer_rotation).toBe("1");
  });

  test("stay off while an agent only looks, and locked whatever it does", async () => {
    const phone = new FakePhone();
    const { list, platform } = await setup({ serial: cable, state: "device", shell: phone.shell });
    const { id } = list()[0]!;
    phone.isOn = false;
    await expect(platform.photo(id)).rejects.toThrow("The screen of the phone is off");
    expect(phone.isOn).toBe(false);
    await platform.act(id, { type: "key", key: "home" });
    expect([phone.isOn, phone.keys]).toEqual([true, ["input keyevent 3"]]);
    phone.isLocked = true;
    for (const work of [
      () => platform.read(id),
      () => platform.act(id, { type: "key", key: "home" }),
      () => platform.open(id, { app: "com.example.app", isFresh: false }),
    ])
      await expect(work()).rejects.toThrow("Ask the person to unlock it");
    expect(phone.keys).toHaveLength(1);
  });
});

test("a phone has the name that people know, or that of its maker before a number", () => {
  const named = (brand: string, model: string, ...titles: string[]) =>
    readDetails(["", "14", "1", "x", brand, model, ...titles].join("\n")).name;
  expect(named("google", "Pixel 6 Pro")).toBe("Pixel 6 Pro");
  expect(named("samsung", "SM-A528B")).toBe("Samsung SM-A528B");
  expect(named("Xiaomi", "2201116SG", "Redmi Note 11 Pro 5G")).toBe("Redmi Note 11 Pro 5G");
  expect(named("", "")).toBe("");
});
