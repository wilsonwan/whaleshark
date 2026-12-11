import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { checkoutRoot } from "./server-bundle.ts";
import { commitTime, packRelease } from "./server-tarball.ts";

let root: string;
let bundle: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-st-"));
  bundle = join(root, "dist", "linux-x64");
  for (const [path, content] of Object.entries({
    node: "#!/bin/sh\n",
    "lib/main.js": "export {};",
    "lib/a.js": "a",
    "node_modules/b/package.json": "{}",
    "bundle.json": "{}",
  })) {
    mkdirSync(dirname(join(bundle, path)), { recursive: true });
    writeFileSync(join(bundle, path), content, { mode: path === "node" ? 0o755 : 0o644 });
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const mtime = 1_700_000_000;
const pack = (maxBytes?: number) =>
  packRelease({ bundleDir: bundle, version: "0.0.1+abc", arch: "x64", mtime, maxBytes });
const tarballName = "whaleshark-server-0.0.1+abc-linux-x64.tar.gz";

test("the commit time is the checkout's last commit's, and a folder outside git fails", async () => {
  const printed = execFileSync("git", ["log", "-1", "--format=%ct"], { cwd: checkoutRoot });
  expect(await commitTime(checkoutRoot)).toBe(Number(printed.toString().trim()));
  await expect(commitTime(root)).rejects.toThrow("needs the time of the checkout's last commit");
});

test("the release file sits beside the bundle folder and holds it under one top folder", async () => {
  const file = await pack();
  expect(file).toBe(join(root, "dist", tarballName));
  expect(readdirSync(join(root, "dist")).sort()).toEqual(["linux-x64", tarballName]);
  const listing = execFileSync(
    "tar",
    ["--list", "--verbose", "--numeric-owner", "--full-time", "-zf", file],
    { env: { ...process.env, TZ: "UTC", LC_ALL: "C" } },
  )
    .toString()
    .trim()
    .split("\n")
    .map((line) => line.split(/\s+/));
  const top = "whaleshark-server-0.0.1+abc-linux-x64";
  expect(listing.map((fields) => fields[5])).toEqual([
    `${top}/`,
    `${top}/bundle.json`,
    `${top}/lib/`,
    `${top}/lib/a.js`,
    `${top}/lib/main.js`,
    `${top}/node`,
    `${top}/node_modules/`,
    `${top}/node_modules/b/`,
    `${top}/node_modules/b/package.json`,
  ]);
  for (const fields of listing) {
    expect(fields[1]).toBe("0/0");
    expect(`${fields[3]} ${fields[4]}`).toBe("2023-11-14 22:13:20");
  }
  expect(listing.find((fields) => fields[5] === `${top}/node`)?.[0]).toBe("-rwxr-xr-x");
  expect(listing.find((fields) => fields[5] === `${top}/lib/a.js`)?.[0]).toBe("-rw-r--r--");
});

test("two packs of one folder give the same bytes, whatever the files' times and group modes", async () => {
  const first = readFileSync(await pack());
  utimesSync(join(bundle, "lib", "a.js"), 1, 2);
  utimesSync(join(bundle, "lib"), 3, 4);
  chmodSync(join(bundle, "lib", "a.js"), 0o600);
  const second = readFileSync(await pack());
  expect(second.equals(first)).toBe(true);
  expect(first.subarray(4, 8).readUInt32LE()).toBe(0);
});

test("a release file over the limit fails and leaves neither the file nor the partial", async () => {
  const size = readFileSync(await pack()).length;
  rmSync(join(root, "dist", tarballName));
  expect(await pack(size)).toBe(join(root, "dist", tarballName));
  rmSync(join(root, "dist", tarballName));
  await expect(pack(size - 1)).rejects.toThrow(
    `The release file has ${size} bytes, over the limit of ${size - 1}`,
  );
  expect(readdirSync(join(root, "dist"))).toEqual(["linux-x64"]);
});

test("a partial file left by an earlier build is replaced", async () => {
  writeFileSync(join(root, "dist", `${tarballName}.partial`), "left over");
  await pack();
  expect(readdirSync(join(root, "dist")).sort()).toEqual(["linux-x64", tarballName]);
});

test("a tar that fails leaves no file", async () => {
  rmSync(bundle, { recursive: true });
  await expect(pack()).rejects.toThrow("tar ended with");
  expect(existsSync(join(root, "dist", tarballName))).toBe(false);
  expect(readdirSync(join(root, "dist"))).toEqual([]);
});

test("a version that is not a bundle's is refused before anything is written", async () => {
  await expect(
    packRelease({ bundleDir: bundle, version: "1.2.3+a,b", arch: "x64", mtime }),
  ).rejects.toThrow("is not a version");
  expect(readdirSync(join(root, "dist"))).toEqual(["linux-x64"]);
});
