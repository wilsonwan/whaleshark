import { createHash } from "node:crypto";
import { expect, test } from "vite-plus/test";
import {
  downloads,
  limits,
  parseNightly,
  payload,
  readSums,
  releaseKind,
  withoutDownloads,
} from "./release-manifest.ts";

const version = "1.2.3";
const entry = (name: string) =>
  createHash("sha256").update(name).digest("hex") + "  " + name + "\n";
const lines = payload(version).map(({ name }) => entry(name));
const sums = lines.join("");
const read = (text: string) => readSums(Buffer.from(text, "latin1"));

test("the release tools read exactly the release's nine files in order", () => {
  const { version: found, entries } = read(sums);
  expect(found).toBe(version);
  expect(entries.map(({ name, digest }) => digest + "  " + name + "\n")).toEqual(lines);
});

test.each([version, "0.0.1-nightly.20261222.1"])("the downloads of %s name each system", (name) => {
  const address = `https://github.com/wilsonwan/whaleshark/releases/download/v${name}`;
  expect(downloads(name)).toBe(`<!-- downloads -->

**Download**

- Android: [whaleshark-android-${name}.apk](${address}/whaleshark-android-${name}.apk)
- Windows: [Whaleshark-Setup-${name}-x64.exe](${address}/Whaleshark-Setup-${name}-x64.exe)
- Linux: [Whaleshark-${name}-x86_64.AppImage](${address}/Whaleshark-${name}-x86_64.AppImage)

Chrome and Android ask before an install. That is normal for an app that is not from a store.

<!-- end of downloads -->

`);
});

test("the notes without the downloads keep all other text", () => {
  expect(withoutDownloads(`${downloads(version)}The notes\n`)).toBe("The notes\n");
  expect(withoutDownloads(`Before\n\n${downloads(version)}After`)).toBe("Before\n\nAfter");
  expect(withoutDownloads("<!-- downloads -->\nOther words\n<!-- end of downloads -->")).toBe("");
});

test.each([
  "",
  "An automatic build of `main`.\n\nMerged since 1.2.2:\n",
  "**Download**\n\n- Android: [an app](https://example.com)\n\nThe notes",
  "<!-- downloads -->\n\nThe notes",
  "The notes\n<!-- end of downloads -->",
  "<!-- end of downloads -->\nThe notes\n<!-- downloads -->",
])("notes that do not hold the whole part stay as they are: %j", (notes) => {
  expect(withoutDownloads(notes)).toBe(notes);
});

test.each([
  ...lines.flatMap((line, index) => [
    ["without line " + index, sums.replace(line, "")],
    ["with line " + index + " twice", sums.replace(line, line + line)],
    ["with another name on line " + index, sums.replace(line, line.replace("  ", "  x"))],
    ["with an extra file before line " + index, sums.replace(line, entry("extra") + line)],
  ]),
  ["with an extra file last", sums + entry("extra")],
  ["reversed", lines.toReversed().join("")],
  ["empty", ""],
  ["without a final newline", sums.trimEnd()],
  ["with a blank line", sums + "\n"],
  ["with carriage returns", sums.replaceAll("\n", "\r\n")],
  ["with a byte order mark", "\u00ef\u00bb\u00bf" + sums],
  ["with one space", sums.replace("  ", " ")],
  ["with three spaces", sums.replace("  ", "   ")],
  ["with a folder", sums.replace("  ", "  ../")],
  ["with another case", sums.replace("Whaleshark", "whaleshark")],
  ["with an uppercase digest", sums.replace(/[a-f]/, "A")],
  ["with a short digest", sums.slice(1)],
  ["with two versions", sums.replace(version, "1.2.4")],
  ["of no release", sums.replaceAll(version, "0.0.0")],
  ["over the size limit", "x".repeat(limits.sums + 1)],
])("the release tools refuse a list %s", (_, text) => {
  expect(() => read(text)).toThrow();
});

test("a nightly release has the same nine files, named with its version", () => {
  const nightly = "0.0.1-nightly.20261222.1";
  const names = payload(nightly).map(({ name }) => name);
  expect(names).toEqual([
    "Whaleshark-0.0.1-nightly.20261222.1-x86_64.AppImage",
    "Whaleshark-Setup-0.0.1-nightly.20261222.1-x64.exe",
    "server-release.json",
    "whaleshark-android-0.0.1-nightly.20261222.1.apk",
    "whaleshark-android-0.0.1-nightly.20261222.1.apk.sha256",
    "whaleshark-guest-way-0.0.1-nightly.20261222.1-linux-arm64.gz",
    "whaleshark-guest-way-0.0.1-nightly.20261222.1-linux-x64.gz",
    "whaleshark-server-0.0.1-nightly.20261222.1-linux-arm64.tar.gz",
    "whaleshark-server-0.0.1-nightly.20261222.1-linux-x64.tar.gz",
  ]);
  expect(names).toEqual(names.toSorted());
  expect(names).toEqual(payload("0.0.1").map(({ name }) => name.replace("0.0.1", nightly)));
  const { version: found, entries } = read(names.map(entry).join(""));
  expect(found).toBe(nightly);
  expect(entries.map(({ name }) => name)).toEqual(names);
  expect(() => read(names.map(entry).join("").replace(nightly, "0.0.1"))).toThrow();
});

test("the longest nightly version still names files the apps accept, within the size limit", () => {
  const longest = "999.999.999-nightly.20991231.99";
  const text = payload(longest)
    .map(({ name }) => entry(name))
    .join("");
  expect(read(text).version).toBe(longest);
});

test.each([
  ["0.0.1-nightly.20261222.1", { base: "0.0.1", date: "20261222", number: 1 }],
  ["999.999.999-nightly.20280229.99", { base: "999.999.999", date: "20280229", number: 99 }],
])("%s is a nightly version", (text, parts) => {
  expect(parseNightly(text)).toEqual(parts);
  expect(releaseKind(text)).toBe("nightly");
});

test.each([
  "0.0.1",
  "0.0.1-nightly",
  "0.0.1-nightly.20261222",
  "0.0.1-nightly.20261222.0",
  "0.0.1-nightly.20261222.01",
  "0.0.1-nightly.20261222.100",
  "0.0.1-nightly.20261222.1.1",
  "0.0.1-nightly.20261222.1+abc",
  "0.0.1-nightly.20261222.1\n",
  "0.0.1-nightly.20261322.1",
  "0.0.1-nightly.20260230.1",
  "0.0.1-nightly.20270229.1",
  "0.0.1-nightly.2026122.1",
  "0.0.1-nightly.19991231.1",
  "0.0.1-Nightly.20261222.1",
  "0.0.1-beta.20261222.1",
  "0.0.0-nightly.20261222.1",
  "0.0.1000-nightly.20261222.1",
  "0.01.1-nightly.20261222.1",
  "v0.0.1-nightly.20261222.1",
])("%j is not a nightly version", (text) => {
  expect(parseNightly(text)).toBeUndefined();
  if (text !== "0.0.1") expect(() => payload(text)).toThrow("Invalid draft version.");
});
