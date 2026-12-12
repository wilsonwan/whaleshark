import { randomUUID } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseVersion } from "../apps/server/src/bundle/version.ts";
import { readBounded } from "./android-bounded-read.ts";

const android = "apps/android/version.txt";
const files = ["package.json", "apps/server/package.json", "apps/desktop/package.json", android];

function label(text: string) {
  return text.slice(0, 64).replace(/[^a-zA-Z0-9.+-]/g, "?");
}

export function releaseVersion(text: string) {
  const parsed = text.length <= 11 && parseVersion(text);
  if (
    !parsed ||
    parsed.build !== undefined ||
    parsed.prerelease.length ||
    [parsed.major, parsed.minor, parsed.patch].some((part) => part.length > 3) ||
    text === "0.0.0"
  )
    throw new Error(`Invalid release version "${label(text)}".`);
  return text;
}

function androidVersion(text: string) {
  try {
    return releaseVersion(text.trim());
  } catch {
    throw new Error("Invalid Android app version.");
  }
}

export function appVersion(path = android) {
  return androidVersion(readBounded(path, 64).toString());
}

export function checkVersion(version: string, app = appVersion()) {
  if (version !== app) {
    throw new Error(`The release is ${label(version)}, but the app is ${label(app)}.`);
  }
  releaseVersion(version);
}

function versionFiles(root: string) {
  const entries = files.map((name) => {
    const path = join(root, name);
    const text = new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(
      readBounded(path, name === android ? 64 : 65536),
    );
    if (name === android) return { path, name, text, version: androidVersion(text) };
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new Error(`Invalid JSON in ${name}.`);
    }
    if (
      !value ||
      typeof value !== "object" ||
      !("version" in value) ||
      typeof value.version !== "string" ||
      [...text.matchAll(/"version"\s*:/g)].length !== 1 ||
      !/"version"\s*:\s*"[0-9.]+"/.test(text)
    )
      throw new Error(`Invalid version in ${name}.`);
    return { path, name, text, version: releaseVersion(value.version) };
  });
  if (entries.some((entry) => entry.version !== entries[0].version))
    throw new Error(entries.map(({ name, version }) => `${name} is ${version}`).join(", "));
  return entries;
}

export function repositoryVersion(root = ".") {
  return versionFiles(root)[0].version;
}

export function setVersion(version: string, root = ".", rename = renameSync) {
  releaseVersion(version);
  const entries = versionFiles(root);
  let updatedCount = 0;
  const pending = new Map<string, string>();
  try {
    for (const { path, name, text, version: old } of entries) {
      const updated =
        name === android
          ? text.replace(old, version)
          : text.replace(/("version"\s*:\s*")[0-9.]+"/, `$1${version}"`);
      if (Buffer.byteLength(updated) > (name === android ? 64 : 65536))
        throw new Error("Updated version file too large.");
      const temp = path + "." + randomUUID() + ".tmp";
      pending.set(path, temp);
      writeFileSync(temp, updated, { flag: "wx" });
    }
    for (const [path, temp] of pending) {
      rename(temp, path);
      pending.delete(path);
      updatedCount++;
    }
  } catch {
    const remaining = entries.slice(updatedCount);
    throw new Error(`Still need updating: ${remaining.map((entry) => entry.name).join(", ")}`);
  } finally {
    for (const temp of pending.values()) rmSync(temp, { force: true });
  }
}
