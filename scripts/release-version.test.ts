import {
  mkdirSync,
  readFileSync,
  renameSync,
  readdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { expect, test, onTestFinished } from "vite-plus/test";
import server from "../apps/server/package.json";
import { appVersion, checkVersion, repositoryVersion, setVersion } from "./release-version.ts";

test("the Android app and the bundled server have the same version", () => {
  checkVersion(server.version);
  expect(repositoryVersion()).toBe(server.version);
});

test("a release must match the app version without a tag prefix", () => {
  checkVersion("1.0.1", "1.0.1");
  expect(() => checkVersion("2.0.1", "1.0.1")).toThrow(
    "The release is 2.0.1, but the app is 1.0.1.",
  );
  expect(() => checkVersion("v1.0.1", "1.0.1")).toThrow(
    "The release is v1.0.1, but the app is 1.0.1.",
  );
});

test("a bad input cannot write extra lines or unbounded text to the log", () => {
  expect(() => checkVersion("\n" + "a".repeat(64), "1.0.1")).toThrow(
    `The release is ?${"a".repeat(63)}, but the app is 1.0.1.`,
  );
});

test("a malformed repository version cannot become an APK filename", () => {
  const folder = mkdtempSync(join(tmpdir(), "ws-version-"));
  try {
    const path = join(folder, "version.txt");
    for (const value of ["1.2", "1.2.1000", "../1.2.3", "1.2.3-beta"]) {
      writeFileSync(path, value);
      expect(() => appVersion(path)).toThrow("Invalid Android app version.");
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

const names = [
  "package.json",
  "apps/server/package.json",
  "apps/desktop/package.json",
  "apps/android/version.txt",
];

function copies(root: string, eol = "\n") {
  for (const name of names) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      (name.endsWith(".txt") ? "1.0.0" : '{ "other": "1.0.0", "version" : "1.0.0" }') + eol,
    );
  }
  return () => names.map((name) => readFileSync(join(root, name), "utf8"));
}

test.each(["\r\n", "\n"])("only the four versions change with %j", (eol) => {
  const root = mkdtempSync(join(tmpdir(), "versions-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const read = copies(root, eol);
  const before = read();
  for (const value of [
    "0.0.0",
    "01.0.0",
    "1.00.0",
    "1.2.03",
    "1000.0.0",
    "0.1000.0",
    "0.0.1000",
    "v1.0.0",
    "1.0.0+dev",
    "1.0.0-rc",
    "1.0.0\n",
  ]) {
    expect(() => setVersion(value, root)).toThrow();
    expect(read()).toEqual(before);
  }
  for (const value of ["999.999.999", "0.0.1"]) {
    setVersion(value, root);
    expect(repositoryVersion(root)).toBe(value);
    expect(read()).toEqual(before.map((text) => text.replace(/1\.0\.0(?!.*1\.0\.0)/, value)));
  }
});

test("all mismatches and malformed files fail before the first write", ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "versions-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const name of names) {
    const read = copies(root);
    const path = join(root, name);
    const text = readFileSync(path, "utf8");
    for (const bad of ["{", text.replaceAll("1.0.0", "1.2.3")]) {
      writeFileSync(path, bad);
      const before = read();
      expect(() => setVersion("2.0.0", root)).toThrow();
      if (bad.includes("1.2.3"))
        for (const file of names)
          expect(() => repositoryVersion(root)).toThrow(
            file + " is " + (file === name ? "1.2.3" : "1.0.0"),
          );
      expect(read()).toEqual(before);
    }
  }
  copies(root);
  expect(() =>
    setVersion("2.0.0", root, (from, to) => {
      if (String(to).endsWith("desktop/package.json")) throw Error();
      renameSync(from, to);
    }),
  ).toThrow("Still need updating: apps/desktop/package.json, apps/android/version.txt");
  expect(readdirSync(root, { recursive: true }).some((path) => String(path).endsWith(".tmp"))).toBe(
    false,
  );
});

test("version:set edits only the top-level version even with escaped keys and nested versions", () => {
  const root = mkdtempSync(join(tmpdir(), "versions-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const read = copies(root);
  const path = join(root, names[0]);
  const original = String.raw`{"vers\u0069on":"1.0.0","metadata":{"version":"4.5.6"}}`;
  writeFileSync(path, original);
  setVersion("1.2.3", root);
  expect(read()[0]).toBe(original.replace("1.0.0", "1.2.3"));
  expect(repositoryVersion(root)).toBe("1.2.3");
  writeFileSync(path, String.raw`{"vers\u0069on":"1.2.3","version":"1.2.3"}`);
  const before = read();
  expect(() => setVersion("2.3.4", root)).toThrow(/version/);
  expect(read()).toEqual(before);
});

test("all four staged versions are read back before any rename", () => {
  const root = mkdtempSync(join(tmpdir(), "versions-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const read = copies(root);
  const before = read();
  for (const name of names) {
    let renames = 0;
    expect(() =>
      setVersion(
        "1.2.3",
        root,
        () => {
          renames++;
        },
        (path, text) => {
          writeFileSync(
            path,
            path.startsWith(join(root, name) + ".") ? text.replace("1.2.3", "3.2.1") : text,
          );
        },
      ),
    ).toThrow("Still need updating: " + names.join(", "));
    expect(renames).toBe(0);
    expect(read()).toEqual(before);
    expect(
      readdirSync(root, { recursive: true }).filter((path) => String(path).endsWith(".tmp")),
    ).toEqual([]);
  }
});

test.each(names)("repositoryVersion enforces the read limit on %s", (name) => {
  const root = mkdtempSync(join(tmpdir(), "versions-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  copies(root);
  const path = join(root, name);
  const limit = name.endsWith(".txt") ? 64 : 65536;
  const text = readFileSync(path, "utf8").padEnd(limit);
  writeFileSync(path, text);
  expect(repositoryVersion(root)).toBe("1.0.0");
  expect(() => setVersion("999.999.999", root)).toThrow("Still need updating: " + names.join(", "));
  expect(readFileSync(path, "utf8")).toBe(text);
  writeFileSync(path, text + " ");
  expect(() => repositoryVersion(root)).toThrow(`larger than ${limit} bytes`);
});
