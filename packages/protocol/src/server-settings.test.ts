import { expect, test } from "vite-plus/test";
import {
  followedSettings,
  isFollowedSetting,
  partsOfSetting,
  serverSettingName,
  settingOfParts,
  splitServerSettingName,
  type FollowedSetting,
} from "./server-settings.ts";
import type { SettingsValues } from "./settings.ts";

const price = { agent: null, model: "Large", input: 1, output: 2, cacheRead: 0, cacheWrite: 0 };

const values: Pick<SettingsValues, FollowedSetting> = {
  newSessionAgent: null,
  branchPrefix: "",
  branchNaming: "prefix",
  branchInstructions: "Say why.",
  promptSuggestions: false,
  continueAfterLimit: true,
  snoozeUntilLimit: false,
  worktreeSweep: true,
  worktreeIdleDays: 30,
  updateByItself: true,
  priceOverrides: [price, { ...price, agent: "fake", model: "a/b" }],
  onlyModels: { fake: ["b", "a"], other: [] },
  agentPreferences: {
    fake: { hidden: ["x"], order: ["b"], added: [{ id: "a/b" }, { id: "c", name: "C" }] },
  },
};

test("nothing that decides what an agent may do follows the person", () => {
  expect(Object.keys(followedSettings).sort()).toEqual(Object.keys(values).sort());
  for (const name of ["defaultPermissionMode", "agentAnswerScope", "titleApi", "toString"])
    expect(isFollowedSetting(name)).toBe(false);
});

test("the parts of a value make the value again", () => {
  for (const name of Object.keys(values) as FollowedSetting[])
    expect(settingOfParts(name, partsOfSetting(name, values[name]), values[name])).toEqual(
      values[name],
    );
});

test("a list keeps its order, and an entry new to it comes after", () => {
  const rows = ["c", "a", "b"].map((model) => ({ ...price, model }));
  const parts = new Map([...partsOfSetting("priceOverrides", rows)].reverse());
  expect(settingOfParts("priceOverrides", parts, rows.slice(0, 2))).toEqual(rows);
});

test("entries that make no sense are left out", () => {
  expect(
    settingOfParts("priceOverrides", new Map<string, unknown>([["fake/x", price]]), []),
  ).toEqual([]);
  expect(
    settingOfParts("onlyModels", new Map<string, unknown>([["not an id", ["a"]]]), {}),
  ).toEqual({});
});

test("a name says which setting and part it is of", () => {
  expect(serverSettingName("branchPrefix")).toBe("server.branchPrefix");
  expect(splitServerSettingName("server.branchPrefix")).toEqual({
    setting: "branchPrefix",
    part: "",
  });
  expect(splitServerSettingName(serverSettingName("favorites", "fake/a/b"))).toEqual({
    setting: "favorites",
    part: "fake/a/b",
  });
  expect(splitServerSettingName("theme")).toBeUndefined();
});
