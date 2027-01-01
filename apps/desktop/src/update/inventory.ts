import { isRecord } from "../record.ts";
import {
  checkBundleVersion,
  maxReleaseListBytes,
  parseLaterServerRelease,
  releaseListFileName,
} from "@whaleshark/server-release";
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { readBoundedBytes } from "../bounded-file.ts";
import { keyNames, releaseKind, type ReleaseKind } from "../../../../scripts/release-manifest.ts";
import { keyLimit, parseReleaseKey } from "./signature.ts";

// Electron's patched fs treats app.asar as a directory.
const loadFs: (name: "original-fs") => typeof nodeFs = createRequire(process.execPath);
const fs = process.versions.electron ? loadFs("original-fs") : nodeFs;
class InventoryError extends Error {}

export const inventoryName = "whaleshark-inventory.json";
// Each entry needs at least 97 JSON bytes, so 256 KiB holds fewer than 2,703 files.
// A 512-byte relative name permits at most 255 one-byte directories and a file.
const inventoryLimit = 256 * 1024;
const payloadLimit = 1024 ** 3;
const executable = "Whaleshark.exe";
const helper = "resources/whaleshark-askpass.exe";
const archive = "resources/app.asar";
const keyPath = (kind: ReleaseKind) => "resources/" + keyNames[kind];
const listName = "resources/" + releaseListFileName;
/** The server for Windows, which the app copies out and starts. Its programs are its own. */
const serverFolder = "resources/server/";

type Entry = { name: string; size: number; sha256: string };

export function inventoryPath(folder: string, name: string) {
  const path = join(folder, name);
  if (path.length > 32767) throw new InventoryError("Inventory path too long");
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
  if (!stat.isFile() || stat.nlink !== 1n)
    throw new InventoryError("Invalid inventory file type or link count");
  return stat;
}

function validPart(part: string) {
  return (
    /^[a-z0-9._ @-]+$/i.test(part) &&
    !/[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d) *(?:\.|$)/i.test(part)
  );
}

function packagedFile(name: string, version: string) {
  const key = keyPath(releaseKind(version));
  const lower = name.toLowerCase();
  if (name.startsWith(serverFolder)) return true;
  return (
    lower !== "server" &&
    !lower.startsWith("server/") &&
    (!lower.endsWith(".exe") || name === executable || name === helper) &&
    (!lower.startsWith("resources/") || [archive, helper, key, listName].includes(name))
  );
}

function requireLayout(files: Map<string, unknown>) {
  if (!files.has(executable) || !files.has(helper) || !files.has(archive))
    throw new InventoryError("Incomplete application layout");
}

function installedExtra(part: string, item: nodeFs.Dirent, kind: ReleaseKind) {
  if (item.isDirectory())
    return (
      /^(?:update-(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){2}|\.stage-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(
        part,
      ) ||
      (kind === "nightly" &&
        part.startsWith("update-") &&
        releaseKind(part.slice("update-".length)) === "nightly")
    );
  return (
    item.isFile() &&
    (part === "Uninstall Whaleshark.exe" ||
      part === "uninstallerIcon.ico" ||
      /^active\.json(?:\.[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})?$/.test(part))
  );
}

type Mode = "initial" | "partial" | "complete";

function scan(
  folder: string,
  limit: number,
  mode: Mode = "complete",
  packaged: (name: string) => boolean = () => true,
  expected?: Map<string, Entry>,
  kind: ReleaseKind = "stable",
) {
  const paths = new Set<string>();
  if (expected && mode === "partial") {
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
      throw new InventoryError("Invalid inventory directory");
    directories.set(dir, stat);
    const entries = fs.opendirSync(dir);
    try {
      for (let item = entries.readSync(); item; item = entries.readSync()) {
        const part = item.name;
        const name = prefix + part;
        if (
          name === inventoryName ||
          (mode === "partial" && !paths.has(name)) ||
          (mode === "initial" && !prefix && installedExtra(part, item, kind))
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
          throw new InventoryError("Invalid payload name or inventory size");
        seen.add(lower);
        const path = inventoryPath(dir, part);
        if (item.isDirectory()) {
          if (mode === "partial" && expected?.has(name)) continue;
          const count = files.size;
          walk(path, name + "/");
          if (files.size === count && mode !== "partial")
            throw new InventoryError("Unexpected empty payload directory");
        } else {
          const file = fs.lstatSync(path, { bigint: true });
          if (
            !file.isFile() ||
            file.nlink !== 1n ||
            (expected && expected.get(name)?.size !== Number(file.size))
          ) {
            if (mode === "partial") continue;
            throw new InventoryError("Invalid payload file type, link count or size");
          }
          bytes += Number(file.size);
          if (bytes > limit || !file.size || !packaged(name))
            throw new InventoryError("Invalid payload file or total size");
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
    if (expected && files.size !== expected.size)
      throw new InventoryError("Incomplete inventory contents");
  }
  return { files, directories, bytes };
}

function* hashes(folder: string, tree: ReturnType<typeof scan>) {
  const buffer = Buffer.alloc(1024 * 1024);
  for (const name of [...tree.files.keys()].sort()) {
    const path = inventoryPath(folder, name);
    const before = tree.files.get(name)!;
    const fd = fs.openSync(
      path,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    const hash = createHash("sha256");
    try {
      if (stamp(fs.fstatSync(fd, { bigint: true })) !== stamp(before))
        throw new InventoryError("Payload file changed before reading");
      for (let left = Number(before.size); left > 0;) {
        const count = fs.readSync(fd, buffer, 0, Math.min(left, buffer.length), null);
        if (!count) throw new InventoryError("Incomplete payload read");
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
    if (stamp(fs.lstatSync(path, { bigint: true })) !== stamp(stat))
      throw new InventoryError("Payload directory changed during verification");
  for (const [name, stat] of tree.files)
    if (stamp(regular(inventoryPath(folder, name))) !== stamp(stat))
      throw new InventoryError("Payload file changed during verification");
}

function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

function encode(version: string, files: Entry[]) {
  return Buffer.from(JSON.stringify({ version, files }));
}

export async function writeInventory(folder: string, version: string, limit = payloadLimit) {
  checkBundleVersion(version, "App version");
  const tree = scan(folder, limit, "complete", (name) => packagedFile(name, version));
  const files: Entry[] = [];
  for (const entry of hashes(folder, tree)) {
    if (entry) files.push(entry);
    else await setImmediate();
  }
  const bytes = encode(version, files);
  if (bytes.length > inventoryLimit || tree.bytes + bytes.length > limit)
    throw new InventoryError("Inventory or payload too large");
  fs.writeFileSync(inventoryPath(folder, inventoryName), bytes, { flag: "wx", mode: 0o600 });
}

function inspect(
  folder: string,
  version?: string,
  key?: string,
  mode: Mode = "complete",
  serverDigest?: string,
) {
  const path = inventoryPath(folder, inventoryName);
  if (
    !fs.lstatSync(folder).isDirectory() ||
    fs.realpathSync.native(folder).toLowerCase() !== folder.toLowerCase()
  )
    throw new InventoryError("Invalid inventory root");
  const stat = regular(path);
  const bytes = readBoundedBytes(path, inventoryLimit);
  let inventory: unknown;
  try {
    inventory = JSON.parse(bytes.toString());
  } catch {
    throw new InventoryError("Invalid inventory JSON");
  }
  if (
    !isRecord(inventory) ||
    typeof inventory.version !== "string" ||
    !Array.isArray(inventory.files) ||
    (version !== undefined && version !== inventory.version)
  )
    throw new InventoryError("Invalid inventory version or file list");
  checkBundleVersion(inventory.version, "App version");
  const files = new Map<string, Entry>();
  const seen = new Set([inventoryName]);
  let total = bytes.length;
  let previous = "";
  const entries: unknown[] = inventory.files;
  for (const entry of entries) {
    if (!isRecord(entry)) throw new InventoryError("Invalid inventory entry");
    const { name, size, sha256 } = entry;
    if (
      typeof name !== "string" ||
      name <= previous ||
      Buffer.byteLength(name) > 512 ||
      !name.split("/").every(validPart) ||
      seen.has(name.toLowerCase()) ||
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      typeof sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(sha256)
    )
      throw new InventoryError("Invalid inventory entry");
    previous = name;
    seen.add(name.toLowerCase());
    total += size;
    if (total > payloadLimit) throw new InventoryError("Inventory exceeds payload limit");
    files.set(name, { name, size, sha256 });
  }
  requireLayout(files);
  if (!bytes.equals(Buffer.from(JSON.stringify(inventory))))
    throw new InventoryError("Noncanonical inventory");
  const kind = releaseKind(inventory.version);
  const tree = scan(folder, payloadLimit - bytes.length, mode, undefined, files, kind);
  if (key !== undefined) {
    if (!tree.files.has(keyPath(kind)) || !tree.files.has(listName))
      throw new InventoryError("Missing release key or server list");
    const carried = readBoundedBytes(inventoryPath(folder, keyPath(kind)), keyLimit);
    const list = readBoundedBytes(inventoryPath(folder, listName), maxReleaseListBytes);
    if (
      !parseReleaseKey(carried.toString(), kind).blob.equals(parseReleaseKey(key, kind).blob) ||
      parseLaterServerRelease(new TextDecoder("utf8", { fatal: true }).decode(list)).version !==
        version ||
      (serverDigest !== undefined && digest(list) !== serverDigest)
    )
      throw new InventoryError("Invalid release key or server list");
  }
  return { folder, tree, path, stat, files, digest: digest(bytes) };
}

function* verify(payload: ReturnType<typeof inspect>) {
  for (const entry of hashes(payload.folder, payload.tree)) {
    if (!entry) yield;
    else if (entry.sha256 !== payload.files.get(entry.name)!.sha256)
      throw new InventoryError("Payload checksum mismatch");
  }
  if (stamp(regular(payload.path)) !== stamp(payload.stat))
    throw new InventoryError("Inventory changed during verification");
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
  try {
    const payload = inspect(folder, version, key, "complete", serverDigest);
    for (const _ of verify(payload)) {
      await setImmediate();
      signal?.throwIfAborted();
    }
    return payload.digest;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof InventoryError) throw error;
    throw new InventoryError("Could not read the payload inventory");
  }
}

/** As `verifyInventory`, and refuses any file or field that this version does not package. */
export async function verifyPackage(folder: string, version: string) {
  const verified = await verifyInventory(folder, version);
  const { files } = inspect(folder, version);
  if (
    digest(encode(version, [...files.values()])) !== verified ||
    ![...files.keys()].every((name) => packagedFile(name, version))
  )
    throw new InventoryError("Unexpected packaged file or inventory field");
}

export function verifyInventorySync(folder: string, version: string, key: string, initial = false) {
  const payload = inspect(folder, version, key, initial ? "initial" : "complete");
  for (const _ of verify(payload)) continue;
  return payload.digest;
}

export function removePayload(folder: string, expected: string) {
  const payload = inspect(folder);
  if (payload.digest !== expected) throw new InventoryError("Inventory ownership mismatch");
  for (const _ of verify(payload)) continue;
  removeFiles(payload);
}

export function removePartial(folder: string, version: string, expected?: string) {
  const payload = inspect(folder, version, undefined, "partial");
  if (expected !== undefined && payload.digest !== expected)
    throw new InventoryError("Inventory ownership mismatch");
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
    const path = inventoryPath(folder, name);
    if (
      fs.realpathSync.native(path).toLowerCase() !== path.toLowerCase() ||
      stamp(regular(path)) !== stamp(stat)
    )
      throw new InventoryError("Payload changed before removal");
    fs.unlinkSync(path);
  }
  if (stamp(regular(payload.path)) !== stamp(payload.stat))
    throw new InventoryError("Inventory changed before removal");
  fs.unlinkSync(payload.path);
  for (const dir of [...payload.tree.directories.keys()].reverse()) fs.rmdirSync(dir);
}
