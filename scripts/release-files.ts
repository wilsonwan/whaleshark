import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  opendirSync,
  readSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";

import { limits, payload, readSums, sumsName, signatureName } from "./release-manifest.ts";
export { limits, payload, sumsName, signatureName } from "./release-manifest.ts";

function exactEntries(folder: string, names: string[]) {
  if (!lstatSync(folder).isDirectory()) throw new Error("Expected a release directory.");
  const pending = new Set(names);
  const dir = opendirSync(folder, { bufferSize: 1 });
  try {
    for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
      if (!/^[a-zA-Z0-9._-]{1,128}$/.test(entry.name) || !pending.delete(entry.name))
        throw new Error("Unexpected or duplicate release entry.");
    }
    if (pending.size) throw new Error(`Missing ${[...pending].join(", ")}.`);
  } finally {
    dir.closeSync();
  }
}

function regular(path: string, limit: number) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > limit)
    throw new Error("Invalid release file type or size.");
  return stat;
}

export function collectFiles(source: string, folder: string, version: string) {
  const files = payload(version);
  const groups = [...new Set(files.map((file) => file.group))];
  exactEntries(source, groups);
  for (const group of groups)
    exactEntries(
      join(source, group),
      files.filter((file) => file.group === group).map((file) => file.name),
    );
  for (const { group, name, limit } of files) regular(join(source, group, name), limit);
  mkdirSync(folder);
  for (const { group, name } of files) renameSync(join(source, group, name), join(folder, name));
}

function readFile(path: string, limit: number, consume: (chunk: Buffer) => void) {
  const before = regular(path, limit);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.ino !== before.ino || stat.size !== before.size)
      throw new Error("Release file changed.");
    const buffer = Buffer.alloc(Math.min(1024 * 1024, stat.size + 1));
    let total = 0;
    for (;;) {
      const count = readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - total + 1), null);
      if (!count) break;
      total += count;
      if (total > stat.size) throw new Error("Release file grew.");
      consume(buffer.subarray(0, count));
    }
    if (total !== stat.size || fstatSync(fd).mtimeMs !== stat.mtimeMs)
      throw new Error("Release file changed.");
  } finally {
    closeSync(fd);
  }
}

export function smallFile(path: string, limit: number) {
  const chunks: Buffer[] = [];
  readFile(path, limit, (chunk) => chunks.push(Buffer.from(chunk)));
  return Buffer.concat(chunks);
}

export function checkFiles(
  folder: string,
  version: string,
  mode: "payload" | "draft" | "signed",
  bounds = limits,
) {
  const files = payload(version, bounds);
  const names = files.map((file) => file.name).sort();
  if (mode !== "payload") names.push(sumsName);
  if (mode === "signed") names.push(signatureName);
  exactEntries(folder, names);
  const lines = new Map<string, string>();
  for (const { name, limit } of files) {
    const hash = createHash("sha256");
    readFile(join(folder, name), limit, (chunk) => hash.update(chunk));
    lines.set(name, `${hash.digest("hex")}  ${name}\n`);
  }
  const apk = files.find((file) => file.name.endsWith(".apk"))!.name;
  if (
    !smallFile(join(folder, apk + ".sha256"), bounds.sidecar).equals(Buffer.from(lines.get(apk)!))
  )
    throw new Error("Incorrect APK checksum.");
  const sums = Buffer.from(
    [...lines.keys()]
      .sort()
      .map((name) => lines.get(name))
      .join(""),
  );
  if (sums.length > bounds.sums) throw new Error("Checksums too large.");
  if (mode !== "payload") {
    const actual = smallFile(join(folder, sumsName), bounds.sums);
    if (!actual.equals(sums) || readSums(actual).version !== version)
      throw new Error("SHA256SUMS does not match the release files.");
  }
  return { sums, paths: names.map((name) => join(folder, name)) };
}
