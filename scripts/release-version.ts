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

function manifestVersion(text: string, name: string) {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON in ${name}.`);
  }
  const invalid = new Error(`Invalid or ambiguous version in ${name}.`);
  if (
    !value ||
    typeof value !== "object" ||
    !("version" in value) ||
    typeof value.version !== "string"
  )
    throw invalid;
  const version = releaseVersion(value.version);
  let depth = 0;
  let start: number | undefined;
  for (const match of text.matchAll(/("(?:\\.|[^"\\])*")(\s*:\s*)?|[{}[\]]/g)) {
    const [token, quoted, colon] = match;
    if (!quoted) depth += token === "{" || token === "[" ? 1 : -1;
    else if (depth === 1 && colon && JSON.parse(quoted) === "version") {
      if (start !== undefined) throw invalid;
      start = match.index + token.length + 1;
    }
  }
  if (start === undefined || !text.startsWith(JSON.stringify(version), start - 1)) throw invalid;
  return { version, start };
}

function readVersionFile(name: string, path: string) {
  const text = new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(
    readBounded(path, name === android ? 64 : 65536),
  );
  if (name === android) {
    const version = androidVersion(text);
    return { name, path, text, version, start: text.indexOf(version) };
  }
  return { name, path, text, ...manifestVersion(text, name) };
}

function versionFiles(root: string) {
  const entries = files.map((name) => readVersionFile(name, join(root, name)));
  if (entries.some((entry) => entry.version !== entries[0].version))
    throw new Error(entries.map(({ name, version }) => `${name} is ${version}`).join(", "));
  return entries;
}

export function repositoryVersion(root = ".") {
  return versionFiles(root)[0].version;
}

function stageVersion(path: string, text: string) {
  writeFileSync(path, text, { flag: "wx" });
}

export function setVersion(version: string, root = ".", rename = renameSync, stage = stageVersion) {
  releaseVersion(version);
  const entries = versionFiles(root).map((entry) => ({
    ...entry,
    temp: entry.path + "." + randomUUID() + ".tmp",
  }));
  let updatedCount = 0;
  try {
    for (const { temp, text, start, version: old } of entries) {
      stage(temp, text.slice(0, start) + version + text.slice(start + old.length));
    }
    for (const { name, temp } of entries) {
      checkVersion(version, readVersionFile(name, temp).version);
    }
    for (const { path, temp } of entries) {
      rename(temp, path);
      updatedCount++;
    }
  } catch {
    const remaining = entries.slice(updatedCount);
    throw new Error(`Still need updating: ${remaining.map((entry) => entry.name).join(", ")}`);
  } finally {
    for (const { temp } of entries.slice(updatedCount)) rmSync(temp, { force: true });
  }
}
