import { expect, test } from "vite-plus/test";
import { androidConditions, type ConditionTarget } from "./android-conditions.ts";
import { AndroidPhones } from "./android-phones.ts";
import { ForgottenNotes } from "./test-platform.ts";

function emulator(font = "1.267") {
  const commands: string[] = [];
  let state = 3;
  let speed = 0;
  let current = true;
  const target: ConditionTarget = {
    emulator: true,
    check() {
      if (!current) throw new Error("Detached");
    },
    location: undefined,
    async run(command) {
      expect(this).toBe(target);
      commands.push(command);
      if (command === "cmd device_state print-states")
        return "DeviceState{identifier=1, name='CLOSED'}\nDeviceState{identifier=3, name='OPENED'}";
      if (command === "cmd device_state state") return "DeviceState{identifier=" + state + "}";
      if (command.startsWith("cmd device_state state ")) state = Number(command.at(-1));
      if (command === "settings get system font_scale") return font;
      if (command.startsWith("settings put system font_scale ")) font = command.split(" ").at(-1)!;
      if (command === "cmd uimode night") return "Night mode: no";
      if (command === "dumpsys window displays | grep -E 'mCurrentFocus|mFocusedApp'")
        return "mCurrentFocus=Window{abc u0 org.example.demo/.Main}";
      return "";
    },
    async console(...args) {
      commands.push(args.join(" "));
      if (args[1] === "speed") speed = args[2] === "full" ? 0 : Number(args[2]) * 1000;
      return "download speed: " + speed + " bits/s\nupload speed: " + speed + " bits/s";
    },
  };
  return {
    target,
    commands,
    detach: () => {
      current = false;
    },
  };
}

test("a device reports its actual posture ids and the console takes longitude first", async () => {
  const { target, commands } = emulator();
  expect(await androidConditions(target)).toMatchObject({
    app: "org.example.demo",
    fontScale: 1.267,
    appearance: "light",
    folded: false,
    network: "normal",
  });
  for (const value of [true, false]) {
    expect((await androidConditions(target, { kind: "folded", value })).folded).toBe(value);
    expect(commands).toContain("cmd device_state state " + (value ? "1" : "3"));
  }
  for (const value of ["slow", "fast", "normal"] as const)
    expect((await androidConditions(target, { kind: "network", value })).network).toBe(value);
  expect(commands).toContain("network speed 256");
  expect(commands).toContain("network speed 10000");
  expect(commands).toContain("network speed full");
  await androidConditions(target, { kind: "location", latitude: 8.75, longitude: -72.25 });
  expect(commands).toContain("geo fix -72.25 8.75");
  expect((await androidConditions(target)).location).toEqual({ latitude: 8.75, longitude: -72.25 });
});

test("an unset text size is 100% and can be changed on a new emulator", async () => {
  const { target, commands } = emulator("null\n");
  const before = await androidConditions(target);
  expect(before.available).toContain("fontScale");
  expect(before.fontScale).toBe(1);
  expect((await androidConditions(target, { kind: "fontScale", value: 1.3 })).fontScale).toBe(1.3);
  expect(commands).toContain("settings put system font_scale 1.3");
  expect((await androidConditions(emulator("").target)).available).not.toContain("fontScale");
});

test("a phone restores the default text size even when Android reports it as unset", async () => {
  const notes = new ForgottenNotes();
  notes.set({ display: { handset: { fontScale: 1 } } });
  const commands: string[] = [];
  const phones = new AndroidPhones({
    notes,
    run: async (_, command) => {
      commands.push(command);
      return "null\n";
    },
  });
  await phones.putBack("handset");
  expect(commands).toEqual(["settings put system font_scale 1", "settings get system font_scale"]);
  expect(notes.values.display).toEqual({});
});

test("failed readback, an unsupported operation and a lost transfer give separate refusals", async () => {
  const { target, commands, detach } = emulator();
  delete target.console;
  await expect(androidConditions(target, { kind: "network", value: "fast" })).rejects.toThrow(
    "unavailable",
  );
  await expect(androidConditions(target, { kind: "appearance", value: "dark" })).rejects.toThrow(
    "did not confirm",
  );
  detach();
  await expect(androidConditions(target, { kind: "fontScale", value: 1.15 })).rejects.toThrow(
    "Detached",
  );
  expect(commands.some((c) => c.startsWith("settings put"))).toBe(false);
});

test("a phone keeps its original settings for restoration until Android confirms both", async () => {
  const notes = new ForgottenNotes();
  notes.set({
    display: { handset: { fontScale: 1.234, appearance: "auto" } },
    turned: { handset: { itself: true, sideways: 0 } },
  });
  let night = "yes";
  let font = "1.5";
  const phones = new AndroidPhones({
    notes,
    run: async (_, cmd) => {
      if (cmd === "cmd uimode night auto") night = "auto";
      if (cmd === "cmd uimode night") return "Night mode: " + night;
      return font;
    },
  });
  await expect(phones.putBack("handset")).rejects.toThrow("text size");
  expect(notes.values.display?.handset).toEqual({ fontScale: 1.234 });
  expect(notes.values.turned).toEqual({});
  font = "1.234";
  await phones.putBack("handset");
  expect(night).toBe("auto");
  expect(notes.values.display).toEqual({});
});
