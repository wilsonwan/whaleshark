import { afterEach, expect, test, vi } from "vite-plus/test";
import { notificationSettings } from "./settings";

const key = "whaleshark.notifications";
const defaults = {
  approval: "sound",
  question: "sound",
  finished: "quiet-away",
  failed: "sound",
  automation: "sound",
  badge: true,
};

function load(value: string) {
  localStorage.setItem(key, value);
  return notificationSettings(undefined).get().preferences;
}

afterEach(() => {
  vi.restoreAllMocks();
});

test("only a supported version supplies settings, with a fallback per field", () => {
  for (const value of ["{", "null", "[]", '{"approval":"off"}', '{"version":2,"badge":false}']) {
    expect(load(value)).toEqual(defaults);
  }
  expect(
    load(
      JSON.stringify({
        version: 1,
        approval: "off",
        question: "unknown",
        failed: "quiet",
        badge: "false",
        future: "quiet",
      }),
    ),
  ).toEqual({ ...defaults, approval: "off", failed: "quiet" });
});

test("accepts 1024 UTF-16 units and refuses 1025 before parsing", () => {
  const full = JSON.stringify({ version: 1, badge: false, extra: "🐋".repeat(480) }).padEnd(1024);
  expect(load(full)).toEqual({ ...defaults, badge: false });
  const parse = vi.spyOn(JSON, "parse");
  const oversized = full + " ";
  expect(load(oversized)).toEqual(defaults);
  expect(parse).not.toHaveBeenCalledWith(oversized);
});

test("the automation switch is kept, and an older setting turns it on", () => {
  expect(load(JSON.stringify({ version: 1, badge: true }))).toMatchObject({ automation: "sound" });
  expect(load(JSON.stringify({ version: 1, automation: "off" }))).toMatchObject({
    automation: "off",
  });
});
