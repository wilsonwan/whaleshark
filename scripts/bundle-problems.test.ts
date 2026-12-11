import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { bundleProblem, foreignHeaderProblem } from "./bundle-problems.ts";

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

const good = {
  node: elf(),
  "NODE-LICENSE": "licence",
  "package.json": "{}",
  "bundle.json": "{}",
  "lib/main.js": "export {};",
  "node_modules/koffi/package.json": "{}",
  "node_modules/@koromix/koffi-linux-x64/build/koffi.node": elf(),
};

test("a bundle of a Linux x64 program, its code and the kept packages has no problem", () => {
  put(good);
  expect(bundleProblem(dir)).toBeUndefined();
});

test("a symbolic link is a problem", () => {
  put(good);
  symlinkSync("/bin/sh", join(dir, "lib", "link.js"));
  expect(bundleProblem(dir)).toMatch(/lib\/link\.js.* is a symbolic link/);
});

test("a package the bundle does not keep is a problem", () => {
  put({ ...good, "node_modules/left-pad/package.json": "{}" });
  expect(bundleProblem(dir)).toContain("package left-pad, which the bundle does not keep");
});

test("a scoped package the bundle does not keep is a problem", () => {
  put({ ...good, "node_modules/@koromix/koffi-darwin-arm64/package.json": "{}" });
  expect(bundleProblem(dir)).toContain("@koromix/koffi-darwin-arm64");
});

test("a nested node_modules folder is a problem", () => {
  put({ ...good, "node_modules/koffi/node_modules/koffi/package.json": "{}" });
  expect(bundleProblem(dir)).toContain("nested node_modules");
});

test("a file outside the layout is a problem", () => {
  put({ ...good, "README.md": "text" });
  expect(bundleProblem(dir)).toContain("README.md is not part of a bundle's layout");
  rmSync(join(dir, "README.md"));
  put({ "lib/sub/chunk.js": "export {};" });
  expect(bundleProblem(dir)).toContain("lib/sub/chunk.js");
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
  expect(bundleProblem(dir)).toContain("names another platform");
});

test("folders named for Linux x64 are not a problem", () => {
  put({ ...good, "node_modules/koffi/build/linux_x64/koffi.node": "text" });
  expect(bundleProblem(dir)).toBeUndefined();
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
  const problem = bundleProblem(dir);
  expect(problem).toContain("node_modules/koffi/native.node");
  expect(problem).toContain(message);
});

test("a short file and a text file are not a problem", () => {
  expect(foreignHeaderProblem(Buffer.from("abc"))).toBeUndefined();
  expect(foreignHeaderProblem(Buffer.alloc(0))).toBeUndefined();
  expect(foreignHeaderProblem(Buffer.from("#!/bin/sh\necho hello\n"))).toBeUndefined();
});

test("a bundle over the size limit fails and lists the ten largest files", () => {
  const files: Record<string, Buffer> = {};
  for (let index = 1; index <= 12; index++) {
    files[`lib/file-${String(index).padStart(2, "0")}.js`] = Buffer.alloc(index * 10, "a");
  }
  put({ ...good, ...files });
  expect(bundleProblem(dir, 5000)).toBeUndefined();
  const problem = bundleProblem(dir, 500) ?? "";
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
  expect(bundleProblem(dir, total)).toBeUndefined();
  expect(bundleProblem(dir, total - 1)).toContain("over the limit");
});
