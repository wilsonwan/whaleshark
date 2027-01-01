import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { crc32, inflateRawSync } from "node:zlib";
import type { BundleTree } from "../apps/server/src/bundle/manifest.ts";
import type { ExtractedNode } from "./node-runtime.ts";

const run = promisify(execFile);

/** Starts the server from any folder, also one with spaces in its path, and ends with its exit code. */
export const windowsLauncherText = [
  "@echo off",
  '"%~dp0node.exe" --disable-sigusr1 "%~dp0lib\\main.js" %*',
  "exit /b %ERRORLEVEL%",
  "",
].join("\r\n");

export const windowsReleaseFileName = (version: string) =>
  `whaleshark-server-${version}-win32-x64.tar.gz`;

/** What a Windows x64 bundle cannot do without, beside what every bundle holds. */
export const windowsRequiredFiles: readonly string[] = [
  "node.exe",
  "whaleshark-server.cmd",
  "node_modules/node-pty/prebuilds/win32-x64/conpty.node",
  "node_modules/node-pty/prebuilds/win32-x64/conpty_console_list.node",
  "node_modules/node-pty/prebuilds/win32-x64/conpty/conpty.dll",
  "node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe",
  "node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node",
  "node_modules/@transcribe-cpp/win32-x64-cpu-vulkan/transcribe.dll",
  "node_modules/@transcribe-cpp/win32-x64-cpu-vulkan/ggml.dll",
  "node_modules/@transcribe-cpp/win32-x64-cpu-vulkan/ggml-base.dll",
  "node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node",
  "node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll",
];

const zipEnd = 0x06054b50;
const zipCentral = 0x02014b50;
const zipLocal = 0x04034b50;
const zipEndBytes = 22;
const maxZipComment = 0xffff;
const maxMemberBytes = 200 * 1024 * 1024;

/**
 * The bytes of the named members of a zip archive, read from its central directory. Throws for an
 * archive with more than 65,534 members or over 4 GiB, a missing member, a way of packing other
 * than stored and deflated, and a member whose size or checksum is not the listed one.
 */
export function zipMembers(archive: Buffer, names: readonly string[]): Map<string, Buffer> {
  const from = Math.max(0, archive.length - zipEndBytes - maxZipComment);
  let end = -1;
  for (let at = archive.length - zipEndBytes; at >= from; at--) {
    if (archive.readUInt32LE(at) === zipEnd) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error("The archive is not a zip file");
  const count = archive.readUInt16LE(end + 10);
  const start = archive.readUInt32LE(end + 16);
  if (count === 0xffff || start === 0xffffffff) throw new Error("The zip file is too large");
  const wanted = new Set(names);
  const found = new Map<string, Buffer>();
  let at = start;
  for (let index = 0; index < count; index++) {
    if (at + 46 > archive.length || archive.readUInt32LE(at) !== zipCentral)
      throw new Error("The zip file's list of members is cut");
    const method = archive.readUInt16LE(at + 10);
    const checksum = archive.readUInt32LE(at + 16);
    const packed = archive.readUInt32LE(at + 20);
    const size = archive.readUInt32LE(at + 24);
    const nameBytes = archive.readUInt16LE(at + 28);
    const extraBytes = archive.readUInt16LE(at + 30);
    const commentBytes = archive.readUInt16LE(at + 32);
    const local = archive.readUInt32LE(at + 42);
    const name = archive.subarray(at + 46, at + 46 + nameBytes).toString("utf8");
    at += 46 + nameBytes + extraBytes + commentBytes;
    if (!wanted.has(name)) continue;
    if (found.has(name)) throw new Error(`The zip file holds ${name} twice`);
    if (size > maxMemberBytes) throw new Error(`${name} in the zip file is too large`);
    if (local + 30 > archive.length || archive.readUInt32LE(local) !== zipLocal)
      throw new Error(`${name} in the zip file has no header`);
    const data = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    if (data + packed > archive.length) throw new Error(`${name} in the zip file is cut`);
    const bytes = archive.subarray(data, data + packed);
    let contents: Buffer;
    if (method === 0) contents = Buffer.from(bytes);
    else if (method === 8) contents = inflateRawSync(bytes, { maxOutputLength: size + 1 });
    else throw new Error(`${name} in the zip file is packed in a way that is not supported`);
    if (contents.length !== size || crc32(contents) !== checksum)
      throw new Error(`${name} in the zip file does not match its checksum`);
    found.set(name, contents);
  }
  const missing = names.find((name) => !found.has(name));
  if (missing !== undefined) throw new Error(`The zip file holds no ${missing}`);
  return found;
}

/** Writes only `node.exe` and `LICENSE` of Node's Windows archive into `into`, and returns their paths. */
export function extractWindowsNode(archive: string, version: string, into: string): ExtractedNode {
  const root = `node-v${version}-win-x64`;
  const members = zipMembers(readFileSync(archive), [`${root}/node.exe`, `${root}/LICENSE`]);
  const write = (name: string) => {
    const path = join(into, name);
    writeFileSync(path, members.get(`${root}/${name}`)!, { flag: "wx" });
    return path;
  };
  return { node: write("node.exe"), license: write("LICENSE") };
}

export interface LockedPackage {
  name: string;
  version: string;
  /** The SHA-512 that the lockfile names, as base64. */
  sha512: string;
}

/** The package as `pnpm-lock.yaml` pins it. Throws when the lockfile does not name that version. */
export function lockedPackage(lockfile: string, name: string, version: string): LockedPackage {
  const key = `'${name}@${version}':`;
  const lines = lockfile.split("\n");
  for (let index = 0; index < lines.length; index++) {
    if (lines[index]?.trim() !== key) continue;
    const found = /^\s+resolution: \{integrity: sha512-([A-Za-z0-9+/]{86}==)\}$/.exec(
      lines[index + 1] ?? "",
    );
    if (found?.[1]) return { name, version, sha512: found[1] };
  }
  throw new Error(`pnpm-lock.yaml does not pin ${name} ${version}`);
}

export const packageRegistry = "https://registry.npmjs.org/";
export const maxPackageBytes = 100 * 1024 * 1024;
const packageTimeoutMs = 5 * 60_000;
const unpackTimeoutMs = 2 * 60_000;

function sha512(file: string): string {
  return createHash("sha512").update(readFileSync(file)).digest("base64");
}

/**
 * The path of the package's archive in the cache, after its SHA-512 matched the lockfile's. A
 * cached file is hashed again before it is used, and deleted when it does not match. A missing one
 * is downloaded from the registry to a `.partial` file, which is renamed only when it matches.
 */
export async function ensurePackage(
  locked: LockedPackage,
  cacheDir: string,
  download: typeof fetch = fetch,
): Promise<string> {
  const base = locked.name.split("/").at(-1) ?? "";
  if (
    !/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(locked.name) ||
    !/^[0-9A-Za-z.+-]+$/.test(locked.version)
  )
    throw new Error(`${locked.name} ${locked.version} is not a package of the registry`);
  const file = join(cacheDir, `${locked.name.replace("/", "+")}-${locked.version}.tgz`);
  const mismatch = (what: string, actual: string) =>
    new Error(`${what} has SHA-512 ${actual}, not the one in pnpm-lock.yaml`);
  mkdirSync(cacheDir, { recursive: true });
  const cached = lstatSync(file, { throwIfNoEntry: false });
  if (cached) {
    if (!cached.isFile() || cached.size > maxPackageBytes)
      throw new Error(`${file} is not a package's archive`);
    const actual = sha512(file);
    if (actual === locked.sha512) return file;
    rmSync(file);
    throw mismatch(file, actual);
  }
  const url = `${packageRegistry}${locked.name}/-/${base}-${locked.version}.tgz`;
  const partial = `${file}.${randomBytes(4).toString("hex")}.partial`;
  try {
    const response = await download(url, { signal: AbortSignal.timeout(packageTimeoutMs) });
    if (!response.ok) throw new Error(`The download of ${url} answered ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > maxPackageBytes)
      throw new Error(`The download of ${url} is larger than ${maxPackageBytes} bytes`);
    const actual = createHash("sha512").update(bytes).digest("base64");
    if (actual !== locked.sha512) throw mismatch(url, actual);
    writeFileSync(partial, bytes, { flag: "wx", mode: 0o600 });
    renameSync(partial, file);
  } finally {
    rmSync(partial, { force: true });
  }
  return file;
}

/** Unpacks a package's archive into `into`, and returns the folder of the package in it. */
export async function unpackPackage(archive: string, into: string): Promise<string> {
  mkdirSync(into, { recursive: true });
  await run("tar", ["-xzf", archive, "-C", into, "--no-same-owner", "--no-same-permissions"], {
    timeout: unpackTimeoutMs,
  });
  const folder = join(into, "package");
  if (!lstatSync(join(folder, "package.json")).isFile())
    throw new Error(`${archive} holds no package`);
  return folder;
}

const peMachineX64 = 0x8664;
const pe64 = 0x20b;
const peReadBytes = 4096;
const peNames = /\.(?:exe|dll|node)$/i;
const otherMagics = ["7f454c46", "feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe"];

function readStart(path: string): { bytes: Buffer; size: number } {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const bytes = Buffer.alloc(peReadBytes);
    const length = readSync(fd, bytes, 0, bytes.length, 0);
    return { bytes: bytes.subarray(0, length), size: fstatSync(fd).size };
  } finally {
    closeSync(fd);
  }
}

/**
 * Why the start of a file of `size` bytes is not a whole program or library for Windows x64, or
 * undefined. Only the headers are read: the sections must lie inside the file.
 */
export function peProblem(bytes: Buffer, size: number): string | undefined {
  if (bytes.length < 0x40 || bytes.toString("latin1", 0, 2) !== "MZ")
    return "is not a Windows program";
  const at = bytes.readUInt32LE(0x3c);
  if (at + 24 + 2 > bytes.length || bytes.readUInt32LE(at) !== 0x00004550)
    return "is a Windows program with no PE header";
  const machine = bytes.readUInt16LE(at + 4);
  if (machine !== peMachineX64)
    return `is a Windows program for machine 0x${machine.toString(16)}, not x64`;
  const sections = bytes.readUInt16LE(at + 6);
  const optionalBytes = bytes.readUInt16LE(at + 20);
  if (bytes.readUInt16LE(at + 24) !== pe64) return "is a Windows program that is not 64-bit";
  const table = at + 24 + optionalBytes;
  if (sections === 0 || table + sections * 40 > bytes.length)
    return "is a Windows program with a cut header";
  for (let index = 0; index < sections; index++) {
    const section = table + index * 40;
    const rawBytes = bytes.readUInt32LE(section + 16);
    const rawStart = bytes.readUInt32LE(section + 20);
    if (rawBytes > 0 && rawStart + rawBytes > size) return "is a cut Windows program";
  }
  return undefined;
}

/** The first file of a Windows bundle that is for another system or CPU, is cut, or is missing. */
export function windowsFilesProblem(dir: string, tree: BundleTree): string | undefined {
  for (const path of [...tree.keys()].sort()) {
    const { bytes, size } = readStart(join(dir, path));
    if (peNames.test(path)) {
      const problem = peProblem(bytes, size);
      if (problem) return `${path} ${problem}`;
    } else if (bytes.length >= 4 && otherMagics.includes(bytes.toString("hex", 0, 4))) {
      return `${path} is a program for another system`;
    } else if (bytes.toString("latin1", 0, 2) === "MZ" && peProblem(bytes, size) === undefined) {
      return `${path} is a Windows program under a name that Windows does not load`;
    }
  }
  const missing = windowsRequiredFiles.find((path) => !tree.has(path));
  return missing && `${missing} is not in the bundle`;
}

/** The libraries of Microsoft's Visual C++ runtime, which Windows does not have by itself. */
const visualCpp = /^(?:vcruntime140(?:_1)?|msvcp140(?:_[a-z0-9_]+)?|vcomp140|concrt140)\.dll$/i;

/** The names of the libraries a Windows program imports, read from its import table. */
export function peImports(file: Buffer): string[] {
  if (peProblem(file.subarray(0, peReadBytes), file.length) !== undefined) return [];
  const at = file.readUInt32LE(0x3c);
  const sections = file.readUInt16LE(at + 6);
  const optional = at + 24;
  const table = optional + file.readUInt16LE(at + 20);
  const toOffset = (address: number): number | undefined => {
    for (let index = 0; index < sections; index++) {
      const section = table + index * 40;
      const virtualBytes = Math.max(
        file.readUInt32LE(section + 8),
        file.readUInt32LE(section + 16),
      );
      const virtualStart = file.readUInt32LE(section + 12);
      if (address >= virtualStart && address < virtualStart + virtualBytes)
        return address - virtualStart + file.readUInt32LE(section + 20);
    }
    return undefined;
  };
  const text = (address: number): string | undefined => {
    const start = toOffset(address);
    if (start === undefined || start >= file.length) return undefined;
    const stop = file.indexOf(0, start);
    return stop < 0 || stop - start > 260 ? undefined : file.toString("latin1", start, stop);
  };
  const names: string[] = [];
  // Data directory 1 is the import table, 13 the delayed one; an entry of each is 20 and 32 bytes.
  for (const [directory, entryBytes, nameAt] of [
    [1, 20, 12],
    [13, 32, 4],
  ] as const) {
    if (optional + 112 + directory * 8 + 8 > file.length) continue;
    const address = file.readUInt32LE(optional + 112 + directory * 8);
    let entry = address === 0 ? undefined : toOffset(address);
    while (entry !== undefined && entry + entryBytes <= file.length) {
      const name = file.readUInt32LE(entry + nameAt);
      if (name === 0) break;
      const found = text(name);
      if (found !== undefined) names.push(found);
      entry += entryBytes;
    }
  }
  return names;
}

/** The programs and libraries of the bundle that need the Visual C++ runtime, by their paths. */
export function needsVisualCpp(dir: string, tree: BundleTree): string[] {
  return [...tree.keys()]
    .filter((path) => peNames.test(path))
    .sort()
    .filter((path) =>
      peImports(readFileSync(join(dir, path))).some((name) => visualCpp.test(name)),
    );
}

export const visualCppName = "Microsoft Visual C++ v14 Redistributable for x64";
export const visualCppAddress =
  "https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist";

/** What the bundle's notices say about the runtime that is not in it. */
export function visualCppNotice(needing: readonly string[]): string {
  return [
    visualCppName,
    "Not in this folder. Install it on the computer before the server runs:",
    visualCppAddress,
    "",
    needing.length === 0
      ? "No file of this folder imports it."
      : `These files import its libraries:\n${needing.map((path) => `  ${path}`).join("\n")}`,
    "",
  ].join("\n");
}
