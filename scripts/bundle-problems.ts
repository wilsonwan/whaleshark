import { closeSync, constants, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { programFiles } from "../apps/server/src/guests/files.ts";
import { videoProgramFile } from "../apps/server/src/devices/video-program.ts";
import { wayListName } from "../apps/server/src/guests/way/source.ts";
import { isUnloaded, keptPackages } from "../apps/server/src/bundle/native.ts";
import {
  launcherFileName,
  listTree,
  windowsLauncherFileName,
  windowsNodeFileName,
  type BundleTree,
} from "../apps/server/src/bundle/manifest.ts";
import type { BundlePlatform } from "./server-bundle.ts";
import { windowsFilesProblem } from "./windows-bundle.ts";

export const maxBundleBytes = 256 * 1024 * 1024;

export const noticesFileName = "NOTICES.txt";

/** The library beside Node, under the name that Node asks the system for. */
export const libraryFileName = "libatomic.so.1";

export const guestFolderName = "guest";

const sharedTopLevelFiles = [
  "NODE-LICENSE",
  noticesFileName,
  videoProgramFile,
  "package.json",
  "bundle.json",
];
const topLevelFiles: Readonly<Record<BundlePlatform["system"], ReadonlySet<string>>> = {
  linux: new Set([...sharedTopLevelFiles, "node", launcherFileName, libraryFileName, wayListName]),
  win32: new Set([...sharedTopLevelFiles, windowsNodeFileName, windowsLauncherFileName]),
};

const systemWords: Readonly<Record<BundlePlatform["system"], readonly string[]>> = {
  linux: ["linux"],
  win32: ["win", "win32", "windows"],
};

const everySystemWord: readonly string[] = [
  "darwin",
  "macos",
  "osx",
  "linux",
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
];

const elfClass64 = 2;
const elfLittleEndian = 1;
const elfHeaderBytes = 20;
const machOMagics = ["feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe"];

function packageOf(parts: readonly string[]): string {
  const [first = "", second = ""] = parts;
  return first.startsWith("@") ? `${first}/${second}` : first;
}

function layoutProblem(tree: BundleTree, platform: BundlePlatform): string | undefined {
  const kept = new Set(keptPackages(platform.arch, platform.system).map((entry) => entry.name));
  for (const path of [...tree.keys()].sort()) {
    const parts = path.split("/");
    const [top = "", ...rest] = parts;
    if (top === "node_modules") {
      const name = packageOf(rest);
      if (!kept.has(name))
        return `${path} is in the package ${name}, which the bundle does not keep`;
      if (rest.includes("node_modules")) return `${path} is in a nested node_modules folder`;
      const inPackage = rest.slice(name.split("/").length).join("/");
      if (isUnloaded(inPackage)) return `${path} is a file the server never loads`;
    } else if (top === "lib") {
      if (parts.length !== 2) return `${path} is in a folder of lib, which holds only files`;
    } else if (top === guestFolderName) {
      if (parts.length !== 2 || !Object.hasOwn(programFiles, parts[1] ?? ""))
        return `${path} is not part of the program for guests`;
    } else if (parts.length !== 1 || !topLevelFiles[platform.system].has(top)) {
      return `${path} is not part of a bundle's layout`;
    }
  }
  if (!tree.has(videoProgramFile)) return `${videoProgramFile} is not in the bundle`;
  const missing = Object.keys(programFiles).find((name) => !tree.has(`${guestFolderName}/${name}`));
  return missing && `${guestFolderName}/${missing} is not built`;
}

function foreignFolderProblem(tree: BundleTree, platform: BundlePlatform): string | undefined {
  const own = systemWords[platform.system];
  const foreignWords = new Set([
    ...everySystemWord.filter((word) => !own.includes(word)),
    ...platform.otherCpuWords,
  ]);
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

export function foreignHeaderProblem(header: Buffer, platform: BundlePlatform): string | undefined {
  if (header.length >= 4 && machOMagics.includes(header.subarray(0, 4).toString("hex"))) {
    return "is a macOS binary";
  }
  if (header.length >= 4 && header.readUInt32BE(0) === 0x7f454c46) {
    if (header.length < elfHeaderBytes) return "is a cut ELF file";
    if (header[4] !== elfClass64) return "is an ELF file that is not 64-bit";
    if (header[5] !== elfLittleEndian) return "is an ELF file that is not little-endian";
    const machine = header.readUInt16LE(18);
    if (machine !== platform.elfMachine) {
      return `is an ELF file for machine ${machine}, not ${platform.cpuName}`;
    }
  }
  return undefined;
}

function foreignFileProblem(
  dir: string,
  tree: BundleTree,
  platform: BundlePlatform,
): string | undefined {
  for (const path of [...tree.keys()].sort()) {
    const problem = foreignHeaderProblem(readHeader(join(dir, path)), platform);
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

/** The first reason the folder is not a bundle for `platform` of at most `maxBytes` bytes, or undefined. */
export function bundleProblem(
  dir: string,
  platform: BundlePlatform,
  maxBytes = maxBundleBytes,
): string | undefined {
  let tree: BundleTree;
  try {
    tree = listTree(dir);
  } catch (error) {
    return (error as Error).message;
  }
  return (
    layoutProblem(tree, platform) ??
    foreignFolderProblem(tree, platform) ??
    (platform.system === "win32"
      ? windowsFilesProblem(dir, tree)
      : foreignFileProblem(dir, tree, platform)) ??
    sizeProblem(tree, maxBytes)
  );
}
