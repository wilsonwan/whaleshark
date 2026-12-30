import { expect, test } from "vite-plus/test";
import { serverSettingName } from "./server-settings.ts";
import {
  canShareKey,
  folderKey,
  folderOfKey,
  isOldRemoval,
  projectKeyOfSetting,
  sharedProjectMethods,
  unusedProjectSettings,
} from "./shared-projects.ts";

const dayMs = 24 * 60 * 60 * 1000;
const now = 1_790_000_000_000;
const setting = (name: string, value: unknown, days: number) => ({
  name,
  value,
  stamp: { at: now - days * dayMs, count: 0, by: "0123456789ab" },
});
const nameOf = (key: string) => serverSettingName("projectNames", key);

test("a key stands behind the first slash of a setting's name, with its own slashes", () => {
  expect(projectKeyOfSetting(nameOf("github.com/acme/atlas"))).toBe("github.com/acme/atlas");
  expect(projectKeyOfSetting(serverSettingName("favorites", "fake/one"))).toBeUndefined();
  expect(projectKeyOfSetting("theme")).toBeUndefined();
  expect(folderOfKey(folderKey("notes"))).toBe("notes");
  expect(folderOfKey("github.com/acme/atlas")).toBeNull();
});

test("a key too long for a server to keep is not shared", () => {
  expect(canShareKey("github.com/acme/atlas")).toBe(true);
  expect(canShareKey(`github.com/acme/${"é".repeat(120)}`)).toBe(false);
});

test("only settings of projects that no computer has, unchanged for a month, are unused", () => {
  const settings = [
    setting(nameOf("github.com/acme/here"), "Here", 90),
    setting(nameOf("github.com/acme/gone"), "Gone", 90),
    setting(nameOf("github.com/acme/fresh"), "Fresh", 2),
    setting(nameOf("github.com/acme/removed"), null, 90),
    setting(serverSettingName("projectsApart", folderKey("notes")), true, 90),
    setting(serverSettingName("projectTitleText", "github.com/acme/gone"), "Use German.", 90),
    setting(
      serverSettingName("projectGitText", "github.com/acme/gone"),
      { style: "custom", rules: "TEA:" },
      90,
    ),
    setting(serverSettingName("favorites", "fake/one"), {}, 90),
  ];
  expect(unusedProjectSettings(settings, new Set(["github.com/acme/here"]), now)).toEqual([
    nameOf("github.com/acme/gone"),
    serverSettingName("projectsApart", folderKey("notes")),
    serverSettingName("projectTitleText", "github.com/acme/gone"),
    serverSettingName("projectGitText", "github.com/acme/gone"),
  ]);
});

test("a removal is old after half a year, and no value is one", () => {
  expect(isOldRemoval(setting(nameOf("a/b"), null, 181), now)).toBe(true);
  expect(isOldRemoval(setting(nameOf("a/b"), null, 179), now)).toBe(false);
  expect(isOldRemoval(setting(nameOf("a/b"), "Name", 900), now)).toBe(false);
  expect(isOldRemoval(setting(serverSettingName("words", "a"), null, 900), now)).toBe(false);
});

test("a project is brought by its address or its folder, never by both or neither", () => {
  const { params } = sharedProjectMethods["projects.bring"];
  expect(params.safeParse({ address: "x", folder: "x" }).success).toBe(false);
  expect(params.safeParse({}).success).toBe(false);
  expect(params.safeParse({ folder: "../x" }).success).toBe(false);
});
