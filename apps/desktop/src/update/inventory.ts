import {
  checkBundleVersion,
  maxReleaseListBytes,
  parseServerRelease,
  releaseListFileName,
} from "@whaleshark/server-release";
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { readBoundedBytes } from "../bounded-file.ts";
import { keyLimit, parseReleaseKey } from "./signature.ts";

// Electron's patched fs treats app.asar as a directory.
const fs: typeof nodeFs = process.versions.electron
  ? createRequire(process.execPath)("original-fs")
  : nodeFs;
export const inventoryName = "whaleshark-inventory.json";
const inventoryLimit = 256 * 1024;
const payloadLimit = 1024 ** 3;
const executable = "Whaleshark.exe";
const helper = "resources/whaleshark-askpass.exe";
const archive = "resources/app.asar";
const keyName = "resources/release-key.pub";
const listName = "resources/" + releaseListFileName;

type Entry = { name: string; size: number; sha256: string };
type Inventory = { version: string; files: Entry[] };

function child(folder: string, name: string) {
  const path = join(folder, name);
  if (path.length > 32767) throw Error();
  return path;
}

function stamp(stat: nodeFs.BigIntStats) {
  return [
    stat.dev,
    stat.ino,
    stat.birthtimeNs,
    stat.ctimeNs,
    stat.mtimeNs,
    stat.size,
    stat.nlink,
  ].join(":");
}

function regular(path: string) {
  const stat = fs.lstatSync(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw Error();
  return stat;
}

function validPart(part: string) {
  return (
    /^[a-z0-9._ -]+$/i.test(part) &&
    !/[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)
  );
}

function allowedFile(name: string) {
  const lower = name.toLowerCase();
  return (
    (!lower.endsWith(".exe") || name === executable || name === helper) &&
    (!lower.startsWith("resources/") || [archive, helper, keyName, listName].includes(name))
  );
}

function requireLayout(files: Map<string, unknown>) {
  if (!files.has(executable) || !files.has(helper) || !files.has(archive)) throw Error();
}

type Mode = "initial" | "partial" | "complete";

function scan(
  folder: string,
  limit: number,
  mode: Mode = "complete",
  expected?: Map<string, Entry>,
) {
  const paths = new Set<string>();
  if (expected && mode !== "complete") {
    for (const name of expected.keys()) {
      const parts = name.split("/");
      let path = "";
      for (const part of parts) {
        path = path ? path + "/" + part : part;
        paths.add(path);
      }
    }
  }
  const files = new Map<string, nodeFs.BigIntStats>();
  const directories = new Map<string, nodeFs.BigIntStats>();
  const seen = new Set([inventoryName]);
  let bytes = 0;
  let names = 0;
  function walk(dir: string, prefix: string) {
    const stat = fs.lstatSync(dir, { bigint: true });
    if (!stat.isDirectory() || fs.realpathSync.native(dir).toLowerCase() !== dir.toLowerCase())
      throw Error();
    directories.set(dir, stat);
    const entries = fs.opendirSync(dir);
    try {
      for (let item = entries.readSync(); item; item = entries.readSync()) {
        const part = item.name;
        const name = prefix + part;
        if (
          name === inventoryName ||
          ((mode === "partial" || (mode === "initial" && !prefix)) && !paths.has(name))
        )
          continue;
        const lower = name.toLowerCase();
        names += Buffer.byteLength(part) + (item.isDirectory() ? 0 : 64);
        if (
          names > inventoryLimit ||
          Buffer.byteLength(name) > 512 ||
          seen.has(lower) ||
          !validPart(part)
        )
          throw Error();
        seen.add(lower);
        const path = child(dir, part);
        if (item.isDirectory()) {
          if (mode === "partial" && expected?.has(name)) continue;
          const count = files.size;
          walk(path, name + "/");
          if (files.size === count && mode !== "partial") throw Error();
        } else {
          const file = fs.lstatSync(path, { bigint: true });
          if (
            !file.isFile() ||
            file.nlink !== 1n ||
            (expected && expected.get(name)?.size !== Number(file.size))
          ) {
            if (mode === "partial") continue;
            throw Error();
          }
          bytes += Number(file.size);
          if (bytes > limit || !file.size || !allowedFile(name)) throw Error();
          files.set(name, file);
        }
      }
    } finally {
      entries.closeSync();
    }
  }
  walk(folder, "");
  if (mode !== "partial") {
    requireLayout(files);
    if (expected && files.size !== expected.size) throw Error();
  }
  return { files, directories, bytes };
}

function* hashes(folder: string, tree: ReturnType<typeof scan>) {
  const buffer = Buffer.alloc(1024 * 1024);
  for (const name of [...tree.files.keys()].sort()) {
    const path = child(folder, name);
    const before = tree.files.get(name)!;
    const fd = fs.openSync(
      path,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    const hash = createHash("sha256");
    try {
      if (stamp(fs.fstatSync(fd, { bigint: true })) !== stamp(before)) throw Error();
      for (let left = Number(before.size); left > 0;) {
        const count = fs.readSync(fd, buffer, 0, Math.min(left, buffer.length), null);
        if (!count) throw Error();
        hash.update(buffer.subarray(0, count));
        left -= count;
        yield;
      }
    } finally {
      fs.closeSync(fd);
    }
    yield { name, size: Number(before.size), sha256: hash.digest("hex") };
  }
  for (const [path, stat] of tree.directories)
    if (stamp(fs.lstatSync(path, { bigint: true })) !== stamp(stat)) throw Error();
  for (const [name, stat] of tree.files)
    if (stamp(regular(child(folder, name))) !== stamp(stat)) throw Error();
}

function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function writeInventory(folder: string, version: string, limit = payloadLimit) {
  checkBundleVersion(version, "App version");
  const tree = scan(folder, limit);
  const files: Entry[] = [];
  for (const entry of hashes(folder, tree)) {
    if (entry) files.push(entry);
    else await setImmediate();
  }
  const bytes = Buffer.from(JSON.stringify({ version, files }));
  if (bytes.length > inventoryLimit || tree.bytes + bytes.length > limit) throw Error();
  fs.writeFileSync(child(folder, inventoryName), bytes, { flag: "wx", mode: 0o600 });
}

function inspect(
  folder: string,
  version?: string,
  key?: string,
  mode: Mode = "complete",
  serverDigest?: string,
) {
  const path = child(folder, inventoryName);
  if (
    !fs.lstatSync(folder).isDirectory() ||
    fs.realpathSync.native(folder).toLowerCase() !== folder.toLowerCase()
  )
    throw Error();
  const stat = regular(path);
  const bytes = readBoundedBytes(path, inventoryLimit);
  const inventory: Inventory = JSON.parse(bytes.toString());
  if (!Array.isArray(inventory.files) || (version !== undefined && version !== inventory.version))
    throw Error();
  checkBundleVersion(inventory.version, "App version");
  const files = new Map<string, Entry>();
  const seen = new Set([inventoryName]);
  let total = bytes.length;
  let previous = "";
  for (const { name, size, sha256 } of inventory.files) {
    if (
      typeof name !== "string" ||
      name <= previous ||
      Buffer.byteLength(name) > 512 ||
      !name.split("/").every(validPart) ||
      !allowedFile(name) ||
      seen.has(name.toLowerCase()) ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      typeof sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(sha256)
    )
      throw Error();
    previous = name;
    seen.add(name.toLowerCase());
    total += size;
    if (total > payloadLimit) throw Error();
    files.set(name, { name, size, sha256 });
  }
  requireLayout(files);
  if (
    !bytes.equals(
      Buffer.from(JSON.stringify({ version: inventory.version, files: [...files.values()] })),
    )
  )
    throw Error();
  const tree = scan(folder, payloadLimit - bytes.length, mode, files);
  if (key !== undefined) {
    if (!tree.files.has(keyName) || !tree.files.has(listName)) throw Error();
    const carried = readBoundedBytes(child(folder, keyName), keyLimit);
    const list = readBoundedBytes(child(folder, listName), maxReleaseListBytes);
    if (
      !parseReleaseKey(carried.toString()).blob.equals(parseReleaseKey(key).blob) ||
      parseServerRelease(new TextDecoder("utf8", { fatal: true }).decode(list)).version !==
        version ||
      (serverDigest !== undefined && digest(list) !== serverDigest)
    )
      throw Error();
  }
  return { folder, tree, path, stat, files, digest: digest(bytes) };
}

function* verify(payload: ReturnType<typeof inspect>) {
  for (const entry of hashes(payload.folder, payload.tree)) {
    if (!entry) yield;
    else if (entry.sha256 !== payload.files.get(entry.name)!.sha256) throw Error();
  }
  if (stamp(regular(payload.path)) !== stamp(payload.stat)) throw Error();
}

export function checkInventory(folder: string, version: string, key: string, initial = false) {
  return inspect(folder, version, key, initial ? "initial" : "complete").digest;
}

export async function verifyInventory(
  folder: string,
  version: string,
  key?: string,
  signal?: AbortSignal,
  serverDigest?: string,
) {
  signal?.throwIfAborted();
  const payload = inspect(folder, version, key, "complete", serverDigest);
  for (const _ of verify(payload)) {
    await setImmediate();
    signal?.throwIfAborted();
  }
  return payload.digest;
}

export function verifyInventorySync(folder: string, version: string, key: string) {
  const payload = inspect(folder, version, key);
  for (const _ of verify(payload)) continue;
  return payload.digest;
}

export function removePayload(folder: string, expected: string) {
  const payload = inspect(folder);
  if (payload.digest !== expected) throw Error();
  for (const _ of verify(payload)) continue;
  removeFiles(payload);
}

export function removePartial(folder: string, version: string) {
  const payload = inspect(folder, version, undefined, "partial");
  for (const entry of hashes(folder, payload.tree)) {
    if (entry && entry.sha256 !== payload.files.get(entry.name)!.sha256)
      payload.tree.files.delete(entry.name);
  }
  removeFiles(payload);
}

function removeFiles(payload: ReturnType<typeof inspect>) {
  const { folder } = payload;
  const files = [...payload.tree.files].sort(
    ([left], [right]) => Number(right === executable) - Number(left === executable),
  );
  for (const [name, stat] of files) {
    const path = child(folder, name);
    if (
      fs.realpathSync.native(path).toLowerCase() !== path.toLowerCase() ||
      stamp(regular(path)) !== stamp(stat)
    )
      throw Error();
    fs.unlinkSync(path);
  }
  if (stamp(regular(payload.path)) !== stamp(payload.stat)) throw Error();
  fs.unlinkSync(payload.path);
  for (const dir of [...payload.tree.directories.keys()].reverse()) fs.rmdirSync(dir);
}
