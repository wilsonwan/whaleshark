import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { programFiles } from "../apps/server/src/guests/files.ts";
import { bundleProblem, foreignHeaderProblem } from "./bundle-problems.ts";
import { bundlePlatforms } from "./server-bundle.ts";

const x64 = bundlePlatforms["linux-x64"];
const arm64 = bundlePlatforms["linux-arm64"];

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ws-bp-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function put(files: Record<string, Buffer | string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

function elf(options: { bits?: number; data?: number; machine?: number } = {}): Buffer {
  const header = Buffer.alloc(64);
  header.set([0x7f, 0x45, 0x4c, 0x46, options.bits ?? 2, options.data ?? 1, 1]);
  header.writeUInt16LE(options.machine ?? 0x3e, 18);
  return header;
}

const guest = Object.fromEntries(
  Object.keys(programFiles).map((name) => [`guest/${name}`, "a file of the guest program"]),
);

const good = {
  ...guest,
  node: elf(),
  "NODE-LICENSE": "licence",
  "libatomic.so.1": elf(),
  "scrcpy-server": "a program for Android",
  "package.json": "{}",
  "bundle.json": "{}",
  "lib/main.js": "export {};",
  "node_modules/koffi/package.json": "{}",
  "node_modules/@koromix/koffi-linux-x64/build/koffi.node": elf(),
};

test("a bundle of a Linux x64 program, its code and the kept packages has no problem", () => {
  put(good);
  expect(bundleProblem(dir, x64)).toBeUndefined();
});

test("the program for guests and the one for Android devices are there whole, with nothing of the server beside the first", () => {
  put(good);
  rmSync(join(dir, "guest/web.mjs"));
  expect(bundleProblem(dir, x64)).toBe("guest/web.mjs is not built");
  rmSync(join(dir, "scrcpy-server"));
  expect(bundleProblem(dir, x64)).toBe("scrcpy-server is not in the bundle");
  put({ ...good, "guest/server.mjs": "export {};" });
  expect(bundleProblem(dir, x64)).toBe("guest/server.mjs is not part of the program for guests");
});

test("a symbolic link is a problem", () => {
  put(good);
  symlinkSync("/bin/sh", join(dir, "lib", "link.js"));
  expect(bundleProblem(dir, x64)).toMatch(/lib\/link\.js.* is a symbolic link/);
});

test("a package the bundle does not keep is a problem", () => {
  put({ ...good, "node_modules/left-pad/package.json": "{}" });
  expect(bundleProblem(dir, x64)).toContain("package left-pad, which the bundle does not keep");
});

test("a scoped package the bundle does not keep is a problem", () => {
  put({ ...good, "node_modules/@koromix/koffi-darwin-arm64/package.json": "{}" });
  expect(bundleProblem(dir, x64)).toContain("@koromix/koffi-darwin-arm64");
});

test("a nested node_modules folder is a problem", () => {
  put({ ...good, "node_modules/koffi/node_modules/koffi/package.json": "{}" });
  expect(bundleProblem(dir, x64)).toContain("nested node_modules");
});

test("a file of a kept package that the server never loads is a problem", () => {
  for (const path of [
    "koffi/index.d.ts",
    "koffi/doc/index.html",
    "@koromix/koffi-linux-x64/x.map",
  ]) {
    rmSync(dir, { recursive: true, force: true });
    put({ ...good, [`node_modules/${path}`]: "x" });
    expect(bundleProblem(dir, x64)).toBe(`node_modules/${path} is a file the server never loads`);
  }
  rmSync(dir, { recursive: true, force: true });
  put({ ...good, "node_modules/koffi/LICENSE.md": "MIT" });
  expect(bundleProblem(dir, x64)).toBeUndefined();
});

test("a file outside the layout is a problem", () => {
  put({ ...good, "README.md": "text" });
  expect(bundleProblem(dir, x64)).toContain("README.md is not part of a bundle's layout");
  rmSync(join(dir, "README.md"));
  put({ "lib/sub/chunk.js": "export {};" });
  expect(bundleProblem(dir, x64)).toContain("lib/sub/chunk.js");
});

test.each([
  "node_modules/koffi/build/darwin_arm64/koffi.node",
  "node_modules/koffi/build/musl_x64/koffi.node",
  "node_modules/koffi/build/win32-x64/koffi.node",
  "node_modules/koffi/build/linux-arm64/koffi.node",
  "node_modules/koffi/build/aarch64/koffi.node",
  "node_modules/koffi/build/ia32/koffi.node",
])("a folder that names another platform is a problem: %s", (path) => {
  put({ ...good, [path]: "not a program" });
  expect(bundleProblem(dir, x64)).toContain("names another platform");
});

test("folders named for Linux x64 are not a problem", () => {
  put({ ...good, "node_modules/koffi/build/linux_x64/koffi.node": "text" });
  expect(bundleProblem(dir, x64)).toBeUndefined();
});

test.each([
  ["a 32-bit ELF file", elf({ bits: 1 }), "not 64-bit"],
  ["a big-endian ELF file", elf({ data: 2 }), "not little-endian"],
  ["an ELF file for arm64", elf({ machine: 183 }), "machine 183"],
  ["a cut ELF file", elf().subarray(0, 10), "cut ELF"],
  ["a macOS binary", Buffer.from("cffaedfe0c000001", "hex"), "macOS"],
  ["a 32-bit macOS binary", Buffer.from("feedface00000007", "hex"), "macOS"],
])("%s is a problem", (_name, content, message) => {
  put({ ...good, "node_modules/koffi/native.node": content });
  const problem = bundleProblem(dir, x64);
  expect(problem).toContain("node_modules/koffi/native.node");
  expect(problem).toContain(message);
});

test("a short file and a text file are not a problem", () => {
  expect(foreignHeaderProblem(Buffer.from("abc"), x64)).toBeUndefined();
  expect(foreignHeaderProblem(Buffer.alloc(0), x64)).toBeUndefined();
  expect(foreignHeaderProblem(Buffer.from("#!/bin/sh\necho hello\n"), x64)).toBeUndefined();
});

test("a bundle over the size limit fails and lists the ten largest files", () => {
  const files: Record<string, Buffer> = {};
  for (let index = 1; index <= 12; index++) {
    files[`lib/file-${String(index).padStart(2, "0")}.js`] = Buffer.alloc(index * 10, "a");
  }
  put({ ...good, ...files });
  expect(bundleProblem(dir, x64, 5000)).toBeUndefined();
  const problem = bundleProblem(dir, x64, 500) ?? "";
  expect(problem).toContain("over the limit of 500");
  const listed = problem.split("\n").slice(1);
  expect(listed).toHaveLength(10);
  expect(listed[0]).toBe("  120 lib/file-12.js");
  expect(problem).not.toContain("lib/file-01.js");
});

test("a bundle of exactly the limit passes", () => {
  const files = { ...good, "lib/data.js": Buffer.alloc(100, "a") };
  put(files);
  const total = Object.values(files).reduce((sum, content) => sum + Buffer.byteLength(content), 0);
  expect(bundleProblem(dir, x64, total)).toBeUndefined();
  expect(bundleProblem(dir, x64, total - 1)).toContain("over the limit");
});

const goodArm64 = {
  ...guest,
  node: elf({ machine: 0xb7 }),
  "NODE-LICENSE": "licence",
  "libatomic.so.1": elf({ machine: 0xb7 }),
  "scrcpy-server": "a program for Android",
  "package.json": "{}",
  "bundle.json": "{}",
  "lib/main.js": "export {};",
  "node_modules/koffi/package.json": "{}",
  "node_modules/@koromix/koffi-linux-arm64/linux_arm64/koffi.node": elf({ machine: 0xb7 }),
  "node_modules/@transcribe-cpp/linux-arm64-cpu-vulkan/libengine.so": elf({ machine: 0xb7 }),
  "node_modules/node-pty/prebuilds/linux-arm64/pty.node": elf({ machine: 0xb7 }),
};

test("a bundle of a Linux arm64 program and its packages has no problem as an arm64 bundle", () => {
  put(goodArm64);
  expect(bundleProblem(dir, arm64)).toBeUndefined();
});

test("an arm64 bundle is not an x64 bundle, and an x64 bundle is not an arm64 bundle", () => {
  put(goodArm64);
  expect(bundleProblem(dir, x64)).toContain("@koromix/koffi-linux-arm64");
  rmSync(dir, { recursive: true });
  put(good);
  expect(bundleProblem(dir, arm64)).toContain("@koromix/koffi-linux-x64");
});

test("an x86-64 ELF file is a problem in an arm64 bundle, naming both", () => {
  put({ ...goodArm64, "node_modules/koffi/native.node": elf() });
  expect(bundleProblem(dir, arm64)).toBe(
    "node_modules/koffi/native.node is an ELF file for machine 62, not AArch64",
  );
});

test.each([
  "node_modules/node-pty/prebuilds/linux-x64/pty.node",
  "node_modules/koffi/build/x86_64/koffi.node",
  "node_modules/koffi/build/amd64/koffi.node",
  "node_modules/koffi/build/musl_arm64/koffi.node",
  "node_modules/koffi/build/armv7l/koffi.node",
  "node_modules/koffi/build/darwin-arm64/koffi.node",
])("a folder that names another platform is a problem in an arm64 bundle: %s", (path) => {
  put({ ...goodArm64, [path]: "not a program" });
  expect(bundleProblem(dir, arm64)).toContain("names another platform");
});
