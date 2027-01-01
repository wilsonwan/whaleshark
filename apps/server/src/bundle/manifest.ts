import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
} from "node:fs";
import { join } from "node:path";
import { osReason } from "../exit.ts";
import { quote } from "../log.ts";
import { bundleArchs, checkBundleVersion, type BundleArch } from "@whaleshark/server-release";
export {
  bundleArchs,
  checkBundleVersion,
  maxVersionBytes,
  type BundleArch,
} from "@whaleshark/server-release";

export const manifestFileName = "bundle.json";
export const nodeFileName = "node";
/** Runs the server's program from any folder, such as over SSH. */
export const launcherFileName = "whaleshark";
export const executableFiles: ReadonlySet<string> = new Set([nodeFileName, launcherFileName]);

/** The systems a bundle is built for, as Node names them. */
export const bundleSystems = ["linux", "win32"] as const;
export type BundleSystem = (typeof bundleSystems)[number];
export const windowsNodeFileName = "node.exe";
/** Runs the server's program from any folder on Windows. */
export const windowsLauncherFileName = "whaleshark-server.cmd";

export const maxBundleFiles = 20_000;
export const maxPathBytes = 512;
/** `maxBundleFiles` entries of about 150 bytes each. */
export const maxManifestBytes = 4 * 1024 * 1024;
export const maxDatabaseVersion = 100_000;

const maxShownPath = 200;
const readChunkBytes = 1024 * 1024;

export interface BundleFile {
  /** Relative to the bundle folder, with `/` between its parts. */
  path: string;
  size: number;
  sha256: string;
}

export interface BundleManifest {
  version: string;
  platform: BundleSystem;
  arch: BundleArch;
  /** The version of the bundle's Node, such as `26.15.1`. */
  node: string;
  protocol: number;
  /**
   * The schema number of the newest migration the bundle's server knows. Absent in bundles built
   * before the field existed.
   */
  database?: number;
  /** The server's entry, one of `files`. */
  entry: string;
  /** Every file of the bundle but the manifest itself. */
  files: BundleFile[];
}

/**
 * Throws an Error that names the first problem. A manifest for another system than `system` is
 * one: a computer only ever takes a bundle for its own.
 */
export function parseManifest(value: unknown, system: BundleSystem = "linux"): BundleManifest {
  const record = asRecord(value, "The manifest");
  if (record.version === undefined) throw new Error("The manifest has no version");
  const version = checkBundleVersion(record.version, "The manifest's version");
  if (record.platform !== system) throw new Error(`The manifest's platform is not ${system}`);
  const arch = bundleArchs.find((candidate) => candidate === record.arch);
  if (arch === undefined) throw new Error("The manifest's arch is not x64 or arm64");
  if (system === "win32" && arch !== "x64")
    throw new Error("The manifest's arch is not x64, the only one a Windows bundle is built for");
  if (typeof record.node !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(record.node)) {
    throw new Error("The manifest's node is not a Node version");
  }
  const protocol = record.protocol;
  if (typeof protocol !== "number" || !Number.isSafeInteger(protocol) || protocol < 1) {
    throw new Error("The manifest's protocol is not a protocol major version");
  }
  const database = record.database;
  if (
    database !== undefined &&
    (typeof database !== "number" ||
      !Number.isSafeInteger(database) ||
      database < 1 ||
      database > maxDatabaseVersion)
  ) {
    throw new Error(
      `The manifest's database is not a whole number from 1 to ${maxDatabaseVersion}`,
    );
  }
  const entry = record.entry;
  if (typeof entry !== "string") throw new Error("The manifest has no entry");
  checkPath(entry);
  if (!Array.isArray(record.files)) throw new Error("The manifest has no files");
  if (record.files.length > maxBundleFiles) {
    throw new Error(`The manifest lists more than ${maxBundleFiles} files`);
  }
  const seen = new Set<string>();
  const folded = new Set<string>();
  const files = record.files.map((item: unknown): BundleFile => {
    const file = asRecord(item, "A file of the manifest");
    const { path, size, sha256 } = file;
    if (typeof path !== "string") throw new Error("A file of the manifest has no path");
    checkPath(path);
    if (system === "win32") {
      checkWindowsPath(path);
      const lower = path.toLowerCase();
      if (folded.has(lower) && !seen.has(path))
        throw new Error(`The manifest lists ${quote(path, maxShownPath)} twice, in other capitals`);
      folded.add(lower);
    }
    if (path === manifestFileName) throw new Error(`The manifest lists ${manifestFileName}`);
    if (seen.has(path)) throw new Error(`The manifest lists ${quote(path, maxShownPath)} twice`);
    seen.add(path);
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
      throw new Error(`The size of ${quote(path, maxShownPath)} is not a number of bytes`);
    }
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
      throw new Error(`The SHA-256 of ${quote(path, maxShownPath)} is not 64 hex digits`);
    }
    return { path, size, sha256 };
  });
  if (!seen.has(entry)) throw new Error(`The entry ${quote(entry, maxShownPath)} is not a file`);
  return {
    version,
    platform: system,
    arch,
    node: record.node,
    protocol,
    ...(database === undefined ? {} : { database }),
    entry,
    files,
  };
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${what} is not an object`);
  }
  return value as Record<string, unknown>;
}

function checkPath(path: string): void {
  if (Buffer.byteLength(path) > maxPathBytes) {
    throw new Error(`A path of the manifest is longer than ${maxPathBytes} bytes`);
  }
  const shown = quote(path, maxShownPath);
  if (path.startsWith("/")) throw new Error(`The path ${shown} is absolute`);
  for (const part of path.split("/")) {
    if (part === "..") throw new Error(`The path ${shown} goes up with ..`);
    if (part === "" || part === "." || part.includes("\0")) {
      throw new Error(`The path ${shown} is not a plain relative path`);
    }
  }
}

const windowsDevice = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;

/** Windows reads these as a drive, another folder, a pattern or a device, or drops their end. */
function checkWindowsPath(path: string): void {
  const shown = quote(path, maxShownPath);
  for (const part of path.split("/")) {
    let control = false;
    for (let at = 0; at < part.length; at++) control ||= part.charCodeAt(at) < 0x20;
    if (control || /[\\:*?"<>|]/.test(part) || /[. ]$/.test(part) || windowsDevice.test(part))
      throw new Error(`The path ${shown} is not a plain path on Windows`);
  }
}

/**
 * Reads and checks the manifest of the bundle in `dir`. The manifest is opened without following
 * a symbolic link, and read only up to `maxManifestBytes`. Throws an Error with a message for
 * people when it is missing, unreadable or invalid; the cause of a missing one has the code
 * `ENOENT`.
 */
export function readManifest(dir: string, system: BundleSystem = "linux"): BundleManifest {
  const path = join(dir, manifestFileName);
  let text: string;
  try {
    text = readBounded(path, maxManifestBytes).toString("utf8");
  } catch (error) {
    throw new Error(`Cannot read ${path}: ${osReason(error)}`, { cause: error });
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${path} is not valid JSON`);
  }
  try {
    return parseManifest(value, system);
  } catch (error) {
    throw new Error(`${path}: ${(error as Error).message}`, { cause: error });
  }
}

export function readBounded(path: string, max: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error("it is not a regular file");
    const buffer = Buffer.alloc(max + 1);
    let length = 0;
    for (;;) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (read === 0) break;
      length += read;
      if (length > max) throw new Error(`it is larger than ${max} bytes`);
    }
    return buffer.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

/**
 * The SHA-256 of a file, as hex. A path is opened without following a symbolic link; an open
 * descriptor is read from its current offset and left open. The file is read only up to `size`
 * bytes. Returns undefined when it holds more.
 */
export function hashFile(file: string | number, size: number): string | undefined {
  const fd =
    typeof file === "number" ? file : openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(Math.min(readChunkBytes, size + 1));
    let total = 0;
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      total += read;
      if (total > size) return undefined;
      hash.update(buffer.subarray(0, read));
    }
    return hash.digest("hex");
  } finally {
    if (typeof file !== "number") closeSync(fd);
  }
}

/** What is in a bundle folder: its files by path, with their sizes. */
export type BundleTree = Map<string, number>;

/**
 * Lists the regular files in `dir` and below, by their paths relative to `dir`, without following
 * a symbolic link. Throws an Error that names the first symbolic link or other file that is
 * neither a regular file nor a folder, and stops after `maxBundleFiles + 1` files.
 */
export function listTree(dir: string): BundleTree {
  const tree: BundleTree = new Map();
  const visit = (relative: string) => {
    for (const entry of readdirSync(join(dir, relative), { withFileTypes: true })) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        visit(path);
      } else if (entry.isFile()) {
        tree.set(path, lstatSync(join(dir, path)).size);
        if (tree.size > maxBundleFiles) {
          throw new Error(`${dir} holds more than ${maxBundleFiles} files`);
        }
      } else {
        const kind = entry.isSymbolicLink() ? "a symbolic link" : "not a regular file";
        throw new Error(`${quote(path, maxShownPath)} is ${kind}`);
      }
    }
  };
  visit("");
  return tree;
}

/**
 * Checks the files in `dir` against a manifest: each listed file is there with its size and
 * SHA-256, and there is no other file but the manifest itself. Returns the first problem, naming
 * its file, or undefined when the folder matches.
 */
export function verifyBundle(dir: string, manifest: BundleManifest): string | undefined {
  let tree: BundleTree;
  try {
    tree = listTree(dir);
  } catch (error) {
    return osReason(error);
  }
  for (const file of manifest.files) {
    const shown = quote(file.path, maxShownPath);
    const size = tree.get(file.path);
    if (size === undefined) return `${shown} is missing`;
    if (size !== file.size) return `${shown} has ${size} bytes, not ${file.size}`;
    let sha256: string | undefined;
    try {
      sha256 = hashFile(join(dir, file.path), file.size);
    } catch (error) {
      return `${shown} cannot be read: ${osReason(error)}`;
    }
    if (sha256 !== file.sha256) return `${shown} does not match its SHA-256`;
    if (
      manifest.platform === "linux" &&
      executableFiles.has(file.path) &&
      (lstatSync(join(dir, file.path)).mode & 0o100) === 0
    ) {
      return `${shown} is not executable`;
    }
    tree.delete(file.path);
  }
  tree.delete(manifestFileName);
  const [extra] = [...tree.keys()].sort();
  return extra === undefined ? undefined : `${quote(extra, maxShownPath)} is not in the manifest`;
}
