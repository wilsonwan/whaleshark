import { describe, expect, test } from "vite-plus/test";
import { savedSettings, type SavedSettingName } from "./saved-settings.ts";

const names = Object.keys(savedSettings) as SavedSettingName[];

test.each(names)("%s allows its default, and its name can be part of a key", (name) => {
  const setting = savedSettings[name];
  expect(setting.read(setting.initial)).toEqual(setting.initial);
  expect(name).toMatch(/^[a-zA-Z]+(\.[a-zA-Z]+)?$/);
});

describe("a value that is not allowed", () => {
  test.each<[SavedSettingName, unknown[]]>([
    ["sidebar.foldAfter", [2, "1", null]],
    ["theme", ["sepia", null, 1]],
    ["ask.archive", ["on", 0]],
    ["tools.width", [319, 500.5, Number.NaN, "500"]],
    ["readAloud.speed", [0.49, 2.01, "1"]],
    ["conversation.pause", [901]],
    ["dictation.computer", ["", 7, "a".repeat(513)]],
    ["dictation.microphone", ["a".repeat(513), null]],
    ["sidebar.order", ["forge", [1], Array.from({ length: 65 }, String), ["a".repeat(65)]]],
  ])("of %s is not read", (name, values) => {
    for (const value of values) expect(savedSettings[name].read(value)).toBeUndefined();
  });
});

test("an order keeps a name this version does not know and gains the ones it misses", () => {
  expect(savedSettings["sidebar.order"].read(["bots", "notes", "bots"])).toEqual([
    "bots",
    "notes",
    "forge",
    "automations",
  ]);
});
