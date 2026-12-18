import {
  errorCode,
  maxFilesEntriesRead,
  maxFilesListed,
  maxFilesListedBytes,
  type FileEntry,
  type FileLink,
  type FilesListResult,
} from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { Abandoned, notAFolder, pathRefusal, type FileCall } from "./files-call.ts";
import type { EntryKind, OpenFolder } from "./files-system.ts";
import { compareNames } from "./folders.ts";
import { MethodError } from "./method-error.ts";

export const maxIgnoredOutputBytes = 4 * 1024 * 1024;

const examineBatch = 64;

const ignoredCommand = [
  "ls-files",
  "--others",
  "--ignored",
  "--exclude-standard",
  "--directory",
  "-z",
];

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decode(bytes: Uint8Array): string | undefined {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return undefined;
  }
}

interface Candidate {
  name: string;
  kind: EntryKind;
  size?: number;
}

type Marks =
  | { state: "marked"; all: boolean; names: ReadonlySet<string> }
  | { state: "none" }
  | { state: "unknown"; reason: string };

export interface Listing {
  result: FilesListResult;
  unknownMarks?: string;
}

function byKindThenName(a: Candidate, b: Candidate): number {
  const folders = Number(b.kind === "folder") - Number(a.kind === "folder");
  return folders || compareNames(a.name, b.name);
}

/**
 * Lists one folder of the working folder: at most 20,000 of its entries are read, and at most
 * 5,000 are returned, fewer when one more would bring them past 8 MiB of JSON. An entry that
 * disappears or changes while it is examined is left out.
 */
export async function listFolder(call: FileCall, path: string | undefined): Promise<Listing> {
  const real = await call.resolve(path, "folder");
  let opened: OpenFolder;
  try {
    opened = await call.fs((system) => system.openFolder(real));
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOTDIR") throw notAFolder();
    throw pathRefusal(error, "folder");
  }
  try {
    const relative = await call.checkOpened(opened);
    return await listOpened(call, opened, path, relative.toString());
  } finally {
    await opened.close().catch(() => {});
  }
}

async function listOpened(
  call: FileCall,
  opened: OpenFolder,
  path: string | undefined,
  relative: string,
): Promise<Listing> {
  const folder = opened.path;
  const candidates: Candidate[] = [];
  let total = 0;
  let unlisted = 0;
  let complete = true;
  try {
    for await (const entry of opened.entries()) {
      if (call.abandoned) throw new Abandoned("The call timed out");
      if (total === maxFilesEntriesRead) {
        complete = false;
        break;
      }
      total++;
      const name = decode(entry.name);
      if (name === undefined) unlisted++;
      else if (
        name.toLowerCase() !== ".git" &&
        !call.isDataPath(relative ? relative + "/" + name : name)
      ) {
        const candidate =
          entry.kind === undefined
            ? await lstatCandidate(call, folder, name)
            : { name, kind: entry.kind };
        if (candidate !== undefined) candidates.push(candidate);
      }
    }
  } catch (error) {
    throw pathRefusal(error, "folder");
  }
  candidates.sort(byKindThenName);
  const marks = await ignoredMarks(call, folder, relative);

  const entries: FileEntry[] = [];
  let bytes = 2;
  let cut = false;
  examining: for (let start = 0; start < candidates.length; start += examineBatch) {
    const batch = candidates.slice(start, start + examineBatch);
    const examined = await Promise.all(batch.map((candidate) => examine(call, folder, candidate)));
    for (const found of examined) {
      if (found === undefined) continue;
      if (entries.length === maxFilesListed) {
        cut = true;
        break examining;
      }
      const entry = isIgnored(marks, found) ? { ...found, ignored: true as const } : found;
      const size = Buffer.byteLength(JSON.stringify(entry)) + (entries.length === 0 ? 0 : 1);
      if (bytes + size > maxFilesListedBytes) {
        cut = true;
        break examining;
      }
      bytes += size;
      entries.push(entry);
    }
  }
  return {
    result: {
      path: path ?? "",
      entries,
      truncated: cut || !complete,
      total,
      complete,
      unlisted,
      ignored: marks.state,
    },
    ...(marks.state === "unknown" ? { unknownMarks: marks.reason } : {}),
  };
}

async function lstatCandidate(
  call: FileCall,
  folder: Buffer,
  name: string,
): Promise<Candidate | undefined> {
  try {
    const found = await call.fs((system) => system.lstat(call.entryPath(folder, name)));
    return { name, kind: found.kind, size: found.size };
  } catch (error) {
    if (error instanceof Abandoned) throw error;
    return undefined;
  }
}

async function examine(
  call: FileCall,
  folder: Buffer,
  candidate: Candidate,
): Promise<FileEntry | undefined> {
  const { name, kind } = candidate;
  try {
    switch (kind) {
      case "folder":
      case "other":
        return { name, kind };
      case "file": {
        if (candidate.size !== undefined) return { name, kind, size: candidate.size };
        const found = await call.fs((system) => system.lstat(call.entryPath(folder, name)));
        return found.kind === "file" ? { name, kind, size: found.size } : undefined;
      }
      case "link":
        return { name, kind, link: await linkOf(call, call.entryPath(folder, name)) };
    }
  } catch (error) {
    if (error instanceof Abandoned) throw error;
    return undefined;
  }
}

async function linkOf(call: FileCall, path: Buffer): Promise<FileLink> {
  let real: Buffer;
  try {
    real = await call.fs((system) => system.realPath(path));
  } catch (error) {
    if (error instanceof Abandoned) throw error;
    return { to: "broken", target: null };
  }
  const relative = call.relative(real);
  if (relative === undefined) return { to: "outside", target: null };
  let kind: EntryKind;
  try {
    kind = (await call.fs((system) => system.lstat(real))).kind;
  } catch (error) {
    if (error instanceof Abandoned) throw error;
    return { to: "broken", target: null };
  }
  return { to: kind === "link" ? "other" : kind, target: decode(relative) ?? null };
}

async function ignoredMarks(call: FileCall, folder: Buffer, relative: string): Promise<Marks> {
  let output;
  try {
    output = await call.git(
      folder.toString(),
      call.excludingData(ignoredCommand, relative),
      maxIgnoredOutputBytes,
    );
  } catch (error) {
    if (call.abandoned) throw new Abandoned("The call timed out");
    return {
      state: "unknown",
      reason: error instanceof MethodError ? error.code : errorCode.internal,
    };
  }
  if (output.code !== 0) {
    if (/not a git repository|must be run in a work tree/.test(output.stderr))
      return { state: "none" };
    return { state: "unknown", reason: errorCode.gitFailed };
  }
  const names = new Set<string>();
  let all = false;
  let start = 0;
  for (
    let end = output.stdout.indexOf(0, start);
    end !== -1;
    end = output.stdout.indexOf(0, start)
  ) {
    const record = decode(output.stdout.subarray(start, end));
    start = end + 1;
    if (record === "./") all = true;
    else if (record !== undefined && !record.slice(0, -1).includes("/")) names.add(record);
  }
  return { state: "marked", all, names };
}

function isIgnored(marks: Marks, entry: FileEntry): boolean {
  if (marks.state !== "marked") return false;
  return marks.all || marks.names.has(entry.kind === "folder" ? `${entry.name}/` : entry.name);
}
