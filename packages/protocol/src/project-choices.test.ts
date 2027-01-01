import { expect, test } from "vite-plus/test";
import { entityKinds } from "./directory.ts";
import { settingsUpdateParamsSchema } from "./settings.ts";
import {
  folderMarkColors,
  folderSymbolGroups,
  validFolderEmoji,
  validFolderInitials,
} from "./folder-marks.ts";
import { missionIcons } from "./mission-icons.ts";
import { maxIconChoicesBytes, projectChoicesMethods } from "./project-choices.ts";

const choices = projectChoicesMethods["projects.setChoices"].params;
const project = { name: "Map room", path: "/maps" };
const symbol = { kind: "symbol", name: "map-pin", color: 0 };

test("picture lists stay inside the folder and fit the combined size and count limits", () => {
  const list = projectChoicesMethods["projects.icons"].result;
  const picture = (path: string, bytes = 1) => ({
    path,
    type: "image/png",
    version: "v1",
    data: btoa("\0".repeat(bytes)),
  });
  const exact = [picture("one.png", maxIconChoicesBytes - 1), picture("web/two.png")];
  expect(list.safeParse({ icons: exact }).success).toBe(true);
  expect(list.safeParse({ icons: [...exact, picture("more.png")] }).success).toBe(false);
  const twelve = Array.from({ length: 12 }, (_, i) => picture(`logo${i}.png`));
  expect(list.safeParse({ icons: twelve }).success).toBe(true);
  expect(list.safeParse({ icons: [...twelve, picture("one.png")] }).success).toBe(false);
  for (const path of ["", "/logo.png", "../logo.png", "a//b", "a/./b", "🍀".repeat(257)]) {
    expect(list.safeParse({ icons: [picture(path)] }).success).toBe(false);
  }
});

test("the catalogue offers every symbol once and a valid emoji for each", () => {
  const entries = folderSymbolGroups.flatMap((group) => group.entries);
  expect(entries.map(({ name }) => name).sort()).toEqual(
    missionIcons.map(({ icon }) => icon).sort(),
  );
  for (const { name, emoji } of entries) {
    expect(validFolderEmoji(emoji)).toBe(true);
    expect(
      choices.parse({ project: "p", icon: "", folderMark: { ...symbol, name } }).folderMark,
    ).toMatchObject({ name });
  }
  expect(folderMarkColors.map(({ name }) => name)).toEqual([
    "Blue",
    "Indigo",
    "Purple",
    "Orchid",
    "Pink",
    "Rose",
    "Red",
    "Orange",
    "Amber",
    "Olive",
    "Lime",
    "Green",
    "Jade",
    "Teal",
    "Cyan",
    "Sky",
    "Brown",
    "Slate",
  ]);
  for (const { light, dark } of folderMarkColors) {
    expect(light).toMatch(/^#[0-9a-f]{6}$/);
    expect(dark).toMatch(/^#[0-9a-f]{6}$/);
  }
});

test("a mark travels with the letter fallback in both the request and the directory", () => {
  for (const folderMark of [
    symbol,
    { kind: "emoji", value: "👩🏽‍💻" },
    { kind: "initials", value: "茶٣", color: 17 },
  ]) {
    const sent = { project: "p", icon: "", folderMark };
    expect(choices.parse(sent)).toEqual(sent);
    const data = { ...project, icon: "", folderMark };
    expect(entityKinds.project.data.parse(data)).toEqual(data);
    for (const icon of ["icon.png", null, undefined]) {
      expect(choices.safeParse({ ...sent, icon }).success).toBe(false);
    }
  }
});

test("omission, reset, and older picture and letter writes remain distinct", () => {
  for (const change of [
    { startMode: "ask" },
    { icon: "assets/logo.png" },
    { icon: "" },
    { icon: null },
    { icon: null, folderMark: null },
    { folderMark: null },
  ]) {
    const sent = { project: "p", ...change };
    expect(choices.parse(sent)).toStrictEqual(sent);
  }
  expect(choices.safeParse({ project: "p" }).success).toBe(false);
  expect(entityKinds.project.data.parse(project)).toStrictEqual(project);
});

test("invalid marks fail on write and do not hide the folder on read", () => {
  for (const folderMark of [
    { kind: "later" },
    { ...symbol, name: "missing" },
    { ...symbol, name: "constructor" },
    ...[-1, 0.5, 18, "2", null, undefined].map((color) => ({ ...symbol, color })),
    { kind: "emoji", value: "ok" },
    { kind: "emoji", value: "😄😄" },
    { kind: "initials", value: "abc", color: 1 },
    { kind: "initials", value: "A", color: 18 },
  ]) {
    expect(choices.safeParse({ project: "p", icon: "", folderMark }).success).toBe(false);
    const data = entityKinds.project.data.parse({ ...project, icon: "", folderMark });
    expect(data).toMatchObject({ ...project, icon: "" });
    expect("folderMark" in data && data.folderMark !== undefined).toBe(false);
  }
});

test("a single emoji may be composed but must fit in 64 UTF-8 bytes", () => {
  for (const text of [
    "🌱",
    "🇳🇿",
    "♥️",
    "👍🏽",
    "🧑🏻‍🤝‍🧑🏾",
    "👨‍👩‍👧‍👦",
    "🏳️‍🌈",
    "1️⃣",
    "🏴\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}",
  ])
    expect(validFolderEmoji(text), text).toBe(true);
  const full = "👩‍".repeat(8) + "👩🏾";
  expect(new TextEncoder().encode(full)).toHaveLength(64);
  expect(validFolderEmoji(full)).toBe(true);
  for (const text of [
    "",
    " ",
    "abc",
    "1",
    "*",
    "a️⃣",
    "a🌱",
    "🇳",
    "🏾",
    "🐳🏾",
    "🐳🐳",
    "🌱\n",
    "👩‍",
    full + "‍👩",
  ])
    expect(validFolderEmoji(text), text).toBe(false);
});

test("initials count Unicode letters and decimal digits by code point", () => {
  for (const text of ["a", "Ё", "Å2", "字文", "٣٤", "𐐀𝟘"])
    expect(validFolderInitials(text)).toBe(true);
  for (const text of ["", "a b", "abc", "🦊", "A!", "²", "Ⅵ", "A\n", "١٢٣"])
    expect(validFolderInitials(text)).toBe(false);
});

test("only a folder update can use null to restore inherited browser access", () => {
  const machine = { defaultPermissionMode: "ask", defaultProjectTrust: "ask" };
  for (const agentBrowserAccess of [true, false, null, 0, "off"]) {
    const update = { agentBrowserAccess };
    const flag = typeof agentBrowserAccess === "boolean";
    expect(settingsUpdateParamsSchema.safeParse(update).success).toBe(flag);
    expect(choices.safeParse({ project: "shop", ...update }).success).toBe(
      flag || agentBrowserAccess === null,
    );
    expect(entityKinds.project.data.safeParse({ ...project, ...update }).success).toBe(flag);
    expect(entityKinds.settings.data.safeParse({ ...machine, ...update }).success).toBe(flag);
  }
});

test("a folder changes one agent at a time, including reset, without changing older choices", () => {
  for (const enabled of [true, false, null]) {
    const sent = { project: "p", agentOverride: { agent: "agent1", enabled } };
    expect(choices.parse(sent)).toStrictEqual(sent);
  }
  const older = { project: "p", startMode: "ask" };
  expect(choices.parse(older)).toStrictEqual(older);
  for (const agent of ["", "A", "a-b", "a".repeat(65)]) {
    expect(choices.safeParse({ ...older, agentOverride: { agent, enabled: true } }).success).toBe(
      false,
    );
    expect(
      entityKinds.project.data.safeParse({ ...project, agentOverrides: { [agent]: true } }).success,
    ).toBe(false);
  }
  const agentOverrides = Object.fromEntries(
    Array.from({ length: 64 }, (_, i) => ["a" + i, i % 2 === 0]),
  );
  const data = { ...project, agentOverrides };
  expect(entityKinds.project.data.parse(data)).toStrictEqual(data);
  expect(
    entityKinds.project.data.safeParse({
      ...project,
      agentOverrides: { ...agentOverrides, more: true },
    }).success,
  ).toBe(false);
  expect(
    entityKinds.project.data.safeParse({ ...project, agentOverrides: { a: null } }).success,
  ).toBe(false);
});
