import { createHash } from "node:crypto";
import { expect, test } from "vite-plus/test";
import { limits, payload, readSums } from "./release-manifest.ts";

const version = "1.2.3";
const entry = (name: string) =>
  createHash("sha256").update(name).digest("hex") + "  " + name + "\n";
const lines = payload(version).map(({ name }) => entry(name));
const sums = lines.join("");
const read = (text: string) => readSums(Buffer.from(text, "latin1"));

test("the release tools read exactly the release's seven files in order", () => {
  const { version: found, entries } = read(sums);
  expect(found).toBe(version);
  expect(entries.map(({ name, digest }) => digest + "  " + name + "\n")).toEqual(lines);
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
