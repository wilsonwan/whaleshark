import { closeSync, constants, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { keptPackages } from "../apps/server/src/bundle/native.ts";
import { listTree, type BundleTree } from "../apps/server/src/bundle/manifest.ts";

export const maxBundleBytes = 256 * 1024 * 1024;

const topLevelFiles: ReadonlySet<string> = new Set([
  "node",
  "NODE-LICENSE",
  "package.json",
  "bundle.json",
]);

const foreignWords: ReadonlySet<string> = new Set([
  "darwin",
  "macos",
  "osx",
  "win",
  "win32",
  "windows",
  "freebsd",
  "openbsd",
  "netbsd",
  "sunos",
  "aix",
  "android",
  "musl",
  "ia32",
  "i386",
  "i686",
  "arm",
  "arm64",
  "armv7",
  "armv7l",
  "aarch64",
  "riscv64",
  "ppc64",
  "ppc64le",
  "s390x",
  "mips",
  "mipsel",
  "loong64",
]);

const elfMachineX64 = 0x3e;
const elfClass64 = 2;
const elfLittleEndian = 1;
const elfHeaderBytes = 20;
const machOMagics = ["feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe"];

/** The package folder a path in `node_modules` belongs to, with a scope when it has one. */
function packageOf(parts: readonly string[]): string {
  const [first = "", second = ""] = parts;
  return first.startsWith("@") ? `${first}/${second}` : first;
}

function layoutProblem(tree: BundleTree): string | undefined {
  const kept = new Set(keptPackages.map((entry) => entry.name));
  for (const path of [...tree.keys()].sort()) {
    const parts = path.split("/");
    const [top = "", ...rest] = parts;
    if (top === "node_modules") {
      const name = packageOf(rest);
      if (!kept.has(name))
        return `${path} is in the package ${name}, which the bundle does not keep`;
      if (rest.includes("node_modules")) return `${path} is in a nested node_modules folder`;
    } else if (top === "lib") {
      if (parts.length !== 2) return `${path} is in a folder of lib, which holds only files`;
    } else if (parts.length !== 1 || !topLevelFiles.has(top)) {
      return `${path} is not part of a bundle's layout`;
    }
  }
  return undefined;
}

function foreignFolderProblem(tree: BundleTree): string | undefined {
  const seen = new Set<string>();
  for (const path of [...tree.keys()].sort()) {
    const parts = path.split("/").slice(0, -1);
    for (let index = 0; index < parts.length; index++) {
      const folder = parts.slice(0, index + 1).join("/");
      if (seen.has(folder)) continue;
      seen.add(folder);
      const words = (parts[index] ?? "").toLowerCase().split(/[^a-z0-9]+/);
      const foreign = words.find((word) => foreignWords.has(word));
      if (foreign) return `The folder ${folder} names another platform: ${foreign}`;
    }
  }
  return undefined;
}

function readHeader(path: string): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const header = Buffer.alloc(elfHeaderBytes);
    const length = readSync(fd, header, 0, header.length, 0);
    return header.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

/** Whether the first bytes of a file are a program or library for another platform, and why. */
export function foreignHeaderProblem(header: Buffer): string | undefined {
  if (header.length >= 4 && machOMagics.includes(header.subarray(0, 4).toString("hex"))) {
    return "is a macOS binary";
  }
  if (header.length >= 4 && header.readUInt32BE(0) === 0x7f454c46) {
    if (header.length < elfHeaderBytes) return "is a cut ELF file";
    if (header[4] !== elfClass64) return "is an ELF file that is not 64-bit";
    if (header[5] !== elfLittleEndian) return "is an ELF file that is not little-endian";
    const machine = header.readUInt16LE(18);
    if (machine !== elfMachineX64) return `is an ELF file for machine ${machine}, not x86-64`;
  }
  return undefined;
}

function foreignFileProblem(dir: string, tree: BundleTree): string | undefined {
  for (const path of [...tree.keys()].sort()) {
    const problem = foreignHeaderProblem(readHeader(join(dir, path)));
    if (problem) return `${path} ${problem}`;
  }
  return undefined;
}

function sizeProblem(tree: BundleTree, maxBytes: number): string | undefined {
  let total = 0;
  for (const size of tree.values()) total += size;
  if (total <= maxBytes) return undefined;
  const largest = [...tree.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, 10)
    .map(([path, size]) => `  ${size} ${path}`);
  return `The bundle has ${total} bytes, over the limit of ${maxBytes}. The ten largest files:\n${largest.join("\n")}`;
}

/**
 * The first reason a bundle folder is not a Linux x64 bundle of the allowed size, or undefined:
 * a link or other file that is not regular, a file outside the layout, a package it does not
 * keep, a folder named for another platform, a program or library for another platform, or a
 * total size over `maxBytes`.
 */
export function bundleProblem(dir: string, maxBytes = maxBundleBytes): string | undefined {
  let tree: BundleTree;
  try {
    tree = listTree(dir);
  } catch (error) {
    return (error as Error).message;
  }
  return (
    layoutProblem(tree) ??
    foreignFolderProblem(tree) ??
    foreignFileProblem(dir, tree) ??
    sizeProblem(tree, maxBytes)
  );
}
