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
import { agentDetailsSchema, maxDetailedAgents } from "./agent-details.ts";
import type { SettingsValues } from "./settings.ts";

const price = { agent: null, model: "Large", input: 1, output: 2, cacheRead: 0, cacheWrite: 0 };

const values: Pick<SettingsValues, FollowedSetting> = {
  newSessionAgent: null,
  branchPrefix: "",
  branchNaming: "prefix",
  branchInstructions: "Say why.",
  titleInstructions: "Use uppercase.",
  gitTextStyle: "custom",
  gitTextRules: "Say why.",
  pullRequestTemplate: false,
  dropAgentCredit: true,
  promptSuggestions: false,
  continueAfterLimit: true,
  snoozeUntilLimit: false,
  worktreeSweep: true,
  worktreeIdleDays: 30,
  updateByItself: true,
  priceOverrides: [price, { ...price, agent: "fake", model: "a/b" }],
  modelAliases: [{ agent: null, model: "small", countAs: "Large" }],
  onlyModels: { fake: ["b", "a"], other: [] },
  agentPreferences: {
    fake: { hidden: ["x"], order: ["b"], added: [{ id: "a/b" }, { id: "c", name: "C" }] },
  },
  agentDetails: {
    fake: { name: "Night shift", colour: "#7757dc", removed: true },
    other: { removed: true },
    third: { colour: "#d14343" },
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

test("the name and colour of an agent travel, and that it was removed stays", () => {
  const parts = partsOfSetting("agentDetails", values.agentDetails);
  expect([...parts]).toEqual([
    ["fake", { name: "Night shift", colour: "#7757dc" }],
    ["third", { colour: "#d14343" }],
  ]);
  const now = {
    second: { removed: true as const },
    third: { name: "Old", removed: true as const },
    gone: { name: "Gone" },
  };
  expect(settingOfParts("agentDetails", parts, now)).toEqual({
    fake: { name: "Night shift", colour: "#7757dc" },
    second: { removed: true },
    third: { colour: "#d14343", removed: true },
  });
  const later = new Map<string, unknown>([
    ["fake", { name: "Night shift", colour: "#7757dc", icon: "moon", removed: true }],
    ["other", { icon: "moon" }],
    ["third", { colour: "Red" }],
  ]);
  expect(settingOfParts("agentDetails", later, {})).toEqual({
    fake: { name: "Night shift", colour: "#7757dc" },
  });
});

test("the most agents fit, also with those that another computer names", () => {
  const agents = (letter: string) =>
    Object.fromEntries(
      Array.from({ length: maxDetailedAgents }, (_, index) => [letter + index, { name: letter }]),
    );
  const parts = partsOfSetting("agentDetails", { ...agents("a"), ...agents("b") });
  const value = settingOfParts("agentDetails", parts, agents("b"));
  expect(Object.keys(value as object).sort()).toEqual(Object.keys(agents("b")).sort());
});

test("a reader of the details of agents ignores what it does not know and refuses the rest", () => {
  const read = (own: object) => agentDetailsSchema.safeParse({ fake: own });
  expect(read({ name: "Night shift", icon: "moon" }).data).toEqual({
    fake: { name: "Night shift" },
  });
  expect(read({ icon: "moon" }).data).toEqual({});
  expect(read({ name: "🐋".repeat(40) }).success).toBe(true);
  for (const name of ["", " Fake", "Fake ", "Fa\nke", "a".repeat(41), "\u00a0Fake"])
    expect(read({ name }).success, JSON.stringify(name)).toBe(false);
  for (const colour of ["", "red", "#D14343", "#d14", "d14343", "#d14343ff"])
    expect(read({ colour }).success, colour).toBe(false);
  expect(read({ removed: false }).success).toBe(false);
  const many = Array.from({ length: maxDetailedAgents + 1 }, (_, index) => ["a" + index, {}]);
  expect(agentDetailsSchema.safeParse(Object.fromEntries(many)).success).toBe(false);
  const long = Array.from({ length: maxDetailedAgents }, (_, index) => [
    "a" + index,
    { name: "🐋".repeat(40) },
  ]);
  expect(agentDetailsSchema.safeParse(Object.fromEntries(long)).success).toBe(false);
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
