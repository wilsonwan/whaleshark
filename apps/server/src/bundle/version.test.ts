import { expect, test } from "vite-plus/test";
import { buildIdPattern, compareVersions, parseVersion, type ServerVersion } from "./version.ts";

function version(text: string): ServerVersion {
  const parsed = parseVersion(text);
  if (parsed === undefined) throw new Error(`${text} is not a version`);
  return parsed;
}

test.each([
  ["0.0.1", "0.0.2"],
  ["0.0.9", "0.0.10"],
  ["0.9.0", "0.10.0"],
  ["1.99.99", "2.0.0"],
  ["1.0.0-alpha", "1.0.0"],
  ["1.0.0-alpha", "1.0.0-alpha.1"],
  ["1.0.0-alpha.1", "1.0.0-alpha.beta"],
  ["1.0.0-alpha.beta", "1.0.0-beta"],
  ["1.0.0-beta.2", "1.0.0-beta.11"],
  ["1.0.0-beta.11", "1.0.0-rc.1"],
  ["99999999999999999998.0.0", "99999999999999999999.0.0"],
])("%s is older than %s", (older, newer) => {
  expect(compareVersions(version(older), version(newer))).toBeLessThan(0);
  expect(compareVersions(version(newer), version(older))).toBeGreaterThan(0);
});

test("the build after + is kept and does not count for precedence", () => {
  expect(version("0.0.1+0123456789ab").build).toBe("0123456789ab");
  expect(compareVersions(version("0.0.1+a"), version("0.0.1+b"))).toBe(0);
  expect(compareVersions(version("0.0.1+a"), version("0.0.1"))).toBe(0);
});

test.each([
  "",
  "1",
  "1.0",
  "01.0.0",
  "1.0.0-",
  "1.0.0-01",
  "1.0.0+",
  "1.0.0+a_b",
  "1.0.0-a..b",
  "v1.0.0",
])("%j is not a version", (text) => {
  expect(parseVersion(text)).toBeUndefined();
});

test("a build id is 1 to 40 characters of [0-9A-Za-z.-]", () => {
  expect(buildIdPattern.test("0123456789ab")).toBe(true);
  expect(buildIdPattern.test("a".repeat(40))).toBe(true);
  expect(buildIdPattern.test("a".repeat(41))).toBe(false);
  expect(buildIdPattern.test("")).toBe(false);
  expect(buildIdPattern.test("a+b")).toBe(false);
});
