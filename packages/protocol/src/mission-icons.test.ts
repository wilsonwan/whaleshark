import { expect, test } from "vite-plus/test";
import cases from "./mission-icon-cases.json" with { type: "json" };
import {
  missionIconOf,
  missionIcons,
  missionLookFor,
  searchMissionIcons,
  storedMissionIcon,
} from "./mission-icons.ts";
import { missionColors, missionLimits } from "./missions.ts";

const look = (name: string) => {
  const { icon, color } = missionLookFor(name);
  return [missionIconOf(icon)?.icon ?? icon, color];
};
const none = ["", ""];

test("no two icons share an emoji, a picture or a label, and each has a known colour", () => {
  for (const key of ["emoji", "icon", "label"] as const) {
    const all = missionIcons.map((row) => row[key]);
    expect(new Set(all).size).toBe(all.length);
  }
  for (const row of missionIcons) {
    expect(row.emoji).not.toMatch(/[\uFE0E\uFE0F]/u);
    expect(missionColors).toContain(row.color);
    expect(Array.from(storedMissionIcon(row)).length).toBeLessThanOrEqual(missionLimits.icon);
    for (const word of row.words) expect(word).toMatch(/^[a-z0-9]+$/);
  }
});

test.each([
  ["Tea timer study", ["coffee", "pink"]],
  ["Café", ["coffee", "pink"]],
  ["Bug fixes", ["bug", "red"]],
  ["API performance", ["plug", "orange"]],
  ["The new shop", ["store", "orange"]],
  ["Garden for the street", ["sprout", "green"]],
  ["Boats", ["sailboat", "blue"]],
  ["performance API", ["zap", "orange"]],
  ["our_new-shop!", ["store", "orange"]],
  ["Shopping", ["shopping-cart", "teal"]],
  ["Q3", none],
  ["Übersetzung", none],
  ["🚀", none],
  ["", none],
])("the name “%s” leads to its look", (name, wanted) => {
  expect(look(name)).toEqual(wanted);
});

test.each([
  ["Campaigns", ["dices", "red"]],
  ["Reviews", ["search", "grey"]],
  ["Interviews", ["briefcase", "brown"]],
  ["Sprints", ["timer", "orange"]],
])("the first row that has “%s” with or without its last s counts", (name, wanted) => {
  expect(look(name)).toEqual(wanted);
  expect(look(name.slice(0, -1))).toEqual(wanted);
});

test("the first row that has a word is the one that a name leads to", () => {
  const rows = missionIcons.filter(({ words }) => words.includes("time"));
  expect(rows.map(({ icon }) => icon)).toEqual(["clock", "timer", "alarm-clock"]);
  expect(look("time")).toEqual(["clock", "grey"]);
});

test("a stored icon is one of ours only with the mark behind its emoji", () => {
  expect(missionIconOf("☕\uFE0E")?.label).toBe("Cup");
  expect(missionIconOf("☕")).toBeUndefined();
  expect(missionIconOf("☕\uFE0F")).toBeUndefined();
  expect(missionIconOf("🦑\uFE0E")).toBeUndefined();
  expect(missionIconOf("")).toBeUndefined();
  for (const row of missionIcons) expect(missionIconOf(storedMissionIcon(row))).toBe(row);
});

test.each([
  ["time", ["Clock", "Timer", "Alarm clock"]],
  ["TIME ", ["Clock", "Timer", "Alarm clock"]],
  ["money", ["Piggy bank"]],
  ["clean", ["Recycling"]],
  ["bank pig", ["Piggy bank"]],
  ["boats", ["Sailing boat"]],
  ["café", ["Cup"]],
  ["zzz", []],
  ["!", []],
])("the search “%s” finds its icons", (query, labels) => {
  expect(searchMissionIcons(query).map(({ label }) => label)).toEqual(labels);
});

test("an empty search has every icon", () => {
  expect(searchMissionIcons("")).toEqual(missionIcons);
  expect(searchMissionIcons("  ")).toEqual(missionIcons);
});

/** The phone has the two rules in Kotlin and reads the same file. */
const {
  names,
  searches,
}: {
  names: { name: string; label?: string; color?: string }[];
  searches: { query: string; labels: string[] }[];
} = cases;

test.each(names)("the phone's case of the name “$name”", ({ name, label, color }) => {
  const { icon, color: given } = missionLookFor(name);
  expect(missionIconOf(icon)?.label).toBe(label);
  expect(given).toBe(color ?? "");
});

test.each(searches)("the phone's case of the search “$query”", ({ query, labels }) => {
  expect(searchMissionIcons(query).map(({ label }) => label)).toEqual(labels);
});
