import {
  errorCode,
  isLeftOutOfLibrary,
  legacyAttachmentLimits,
  mediaTypeFor,
  missionLibraryPathSchema,
  missionLimits,
  type MissionLibraryEntry,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import type { MediaPart, MediaSource } from "./data";
import type { MissionMethod } from "./mission-store";
import { failed, ok, type Outcome } from "./project-actions";

export interface MockEntry extends MissionLibraryEntry {
  bytes: Uint8Array<ArrayBuffer>;
  /** The upload that it came from. */
  attachment?: string;
  /** The folder it was removed with. */
  removedWith?: string;
}

type Bytes = Uint8Array<ArrayBuffer>;
type LibraryMethod = Extract<MissionMethod, `missions.library${string}`>;
export type Refusal = { code: string; message: string };

export const mockLibraryLimits: Result<"missions.library">["limits"] = {
  files: missionLimits.library,
  folders: missionLimits.libraryFolders,
  bytes: missionLimits.libraryBytes,
  fileBytes: legacyAttachmentLimits.fileBytes,
};

class Refused extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const textTypes: Readonly<Record<string, string>> = {
  html: "text/html",
  htm: "text/html",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  svg: "image/svg+xml",
};

const starts: readonly (readonly [string, string])[] = [
  ["\x89PNG", "image/png"],
  ["\xff\xd8\xff", "image/jpeg"],
  ["GIF8", "image/gif"],
  ["%PDF-", "application/pdf"],
];

function describe(path: string, bytes: Bytes) {
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  const known = starts.find(([start]) => head.startsWith(start))?.[1] ?? mediaTypeFor(path);
  if (known) return { mediaType: known, firstLine: "" };
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\0")) return { mediaType: null, firstLine: "" };
    const line = text.split(/[\r\n]/).find((each) => each.trim() !== "") ?? "";
    const ending = /\.([^.]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
    return { mediaType: textTypes[ending] ?? "text/plain", firstLine: line.trim().slice(0, 200) };
  } catch {
    return { mediaType: null, firstLine: "" };
  }
}

const same = (a: Bytes, b: Bytes) =>
  a.length === b.length && a.every((byte, index) => byte === b[index]);

function foldersOf(path: string) {
  const names = path.split("/");
  return names.slice(1).map((_, index) => names.slice(0, index + 1).join("/"));
}

const taken = (path: string, kind: string) =>
  new Refused(
    errorCode.conflict,
    `The project already has a ${kind === "folder" ? "folder" : "file"} “${path}”.`,
  );

let made = 0;
const newId = () => `library${++made}`.padEnd(22, "_");

export interface MockFile {
  path: string;
  /** Its text or its bytes. A folder has none. */
  content?: string | Bytes;
  thread?: { id: string; title: string };
  session?: string;
  pinned?: boolean;
  /** When it was added. */
  at?: number;
  removedAt?: number;
}

function entryOf({
  path,
  content,
  thread,
  session,
  pinned = false,
  ...times
}: MockFile): MockEntry {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const isFolder = bytes === undefined;
  const id = newId();
  return {
    id,
    kind: isFolder ? "folder" : "file",
    path,
    size: bytes?.length ?? 0,
    version: isFolder ? null : `version-${id}`,
    ...(isFolder ? { mediaType: null, firstLine: "" } : describe(path, bytes)),
    pinned,
    origin: thread || session ? "agent" : "person",
    thread: thread ?? null,
    session: session ?? null,
    createdAt: times.at ?? Date.now(),
    removedAt: times.removedAt ?? null,
    replacedBy: null,
    bytes: bytes ?? new Uint8Array(),
  };
}

const listed = ({ bytes: _, attachment: __, removedWith: ___, ...entry }: MockEntry) => entry;

/** The files of one mission, kept in the page under the rules of the server. */
export class MockLibrary {
  entries: readonly MockEntry[];
  limits = mockLibraryLimits;
  changedAt = 0;
  readonly #stored: (attachment: string) => Bytes | undefined;

  constructor(files: readonly MockFile[], stored: (attachment: string) => Bytes | undefined) {
    this.#stored = stored;
    this.entries = files.map(entryOf);
    if (files.length) this.changedAt = 1;
  }

  get shown() {
    return this.entries.filter(({ removedAt }) => removedAt === null);
  }

  state() {
    const files = this.shown.filter(({ kind }) => kind === "file").length;
    return { files, changedAt: this.changedAt };
  }

  /** Adds a file as an agent does, in the place of one that is there. */
  put(file: MockFile) {
    this.#keep(entryOf(file), true);
  }

  answer(method: LibraryMethod, params: Params<LibraryMethod>): object | Refusal {
    try {
      return this.#answer(method, params);
    } catch (error) {
      if (error instanceof Refused) return { code: error.code, message: error.message };
      throw error;
    }
  }

  #answer(method: LibraryMethod, params: Params<LibraryMethod>): object {
    switch (method) {
      case "missions.library":
        return {
          entries: this.shown.map(listed),
          bytes: this.shown.reduce((sum, { size }) => sum + size, 0),
          limits: this.limits,
        } satisfies Result<"missions.library">;
      case "missions.libraryRemoved":
        return this.#removed(params as Params<"missions.libraryRemoved">);
      case "missions.libraryAdd": {
        const { attachment, path, replace, fromFolder } = params as Params<"missions.libraryAdd">;
        const wanted = this.#normal(path);
        if (fromFolder && isLeftOutOfLibrary(wanted)) return { entry: null };
        const earlier = this.#at(wanted);
        if (earlier?.attachment === attachment) return { entry: listed(earlier) };
        const content = this.#stored(attachment);
        if (!content)
          throw new Refused(errorCode.notFound, "This upload is no longer stored. Add it again.");
        return {
          entry: listed(this.#keep({ ...entryOf({ path: wanted, content }), attachment }, replace)),
        };
      }
      case "missions.libraryFolder": {
        const path = this.#normal((params as Params<"missions.libraryFolder">).path);
        const there = this.#at(path);
        if (there) throw taken(path, there.kind);
        const folder = entryOf({ path });
        this.#change([...this.#missing(path), folder]);
        return { entry: listed(folder) };
      }
      case "missions.libraryPin": {
        const { entry, pinned } = params as Params<"missions.libraryPin">;
        const found = this.#find(entry);
        if (found.removedAt !== null) throw this.#none();
        if (found.pinned !== pinned) this.#change([{ ...found, pinned }]);
        return { entry: listed(this.#find(entry)) };
      }
      case "missions.libraryRemove": {
        const { entry, removed, replace } = params as Params<"missions.libraryRemove">;
        const found = this.#find(entry);
        if (removed) this.#hide(found);
        else this.#bringBack(found, replace);
        return { entry: listed(this.#find(entry)) };
      }
    }
  }

  #removed({
    before = Infinity,
    limit = missionLimits.libraryPage,
  }: Params<"missions.libraryRemoved">): Result<"missions.libraryRemoved"> {
    const rows = this.entries
      .filter(({ removedAt, removedWith }) => removedAt !== null && removedWith === undefined)
      .filter(({ removedAt }) => removedAt! < before)
      .sort((a, b) => b.removedAt! - a.removedAt!);
    const page = rows.slice(0, limit);
    return {
      entries: page.map((entry) => ({
        ...listed(entry),
        files: this.#wentWith(entry).filter(({ kind }) => kind === "file").length,
      })),
      next: rows.length > limit ? page.at(-1)!.removedAt : null,
    };
  }

  #none() {
    return new Refused(errorCode.notFound, "The project has no such file or folder.");
  }

  #find(id: string) {
    const found = this.entries.find((entry) => entry.id === id);
    if (!found) throw this.#none();
    return found;
  }

  #at = (path: string) => this.shown.find((entry) => entry.path === path);
  #wentWith = ({ id }: MockEntry) => this.entries.filter(({ removedWith }) => removedWith === id);

  #normal(path: string) {
    const { success, data } = missionLibraryPathSchema.safeParse(path.normalize("NFC"));
    if (!success)
      throw new Refused(errorCode.invalidParams, "Give a path of at most 400 characters.");
    return data;
  }

  #missing(path: string) {
    return foldersOf(path).flatMap((folder) => {
      const there = this.#at(folder);
      if (there && there.kind !== "folder") throw taken(folder, there.kind);
      return there ? [] : [entryOf({ path: folder })];
    });
  }

  #keep(entry: MockEntry, replace = false) {
    const old = this.#at(entry.path);
    if (old && same(old.bytes, entry.bytes) && old.kind === "file") return old;
    if (old && (!replace || old.kind !== "file")) throw taken(entry.path, old.kind);
    if (entry.size > this.limits.fileBytes)
      throw new Refused(errorCode.limitReached, "One file of a project has at most 20 MiB.");
    const kept = { ...entry, pinned: entry.pinned || (old?.pinned ?? false) };
    this.#change([
      ...this.#missing(entry.path),
      ...(old ? [{ ...old, removedAt: this.#next(), replacedBy: entry.id }] : []),
      kept,
    ]);
    return kept;
  }

  #hide(entry: MockEntry) {
    if (entry.removedAt !== null) return;
    const removedAt = this.#next();
    this.#change([
      { ...entry, removedAt },
      ...this.shown
        .filter(({ path }) => path.startsWith(`${entry.path}/`))
        .map((each) => ({ ...each, removedAt, removedWith: entry.id })),
    ]);
  }

  #bringBack(entry: MockEntry, replace = false) {
    if (entry.removedAt === null) return;
    const changes = this.#missing(entry.path);
    for (const each of [entry, ...this.#wentWith(entry)]) {
      const { removedWith: _, ...own } = each;
      const there = this.#at(each.path);
      const back = { ...own, removedAt: null, replacedBy: null };
      if (!there) changes.push(back);
      else if (replace && there.kind === "file" && each.kind === "file")
        changes.push(
          { ...there, removedAt: this.#next(), replacedBy: each.id },
          { ...back, pinned: there.pinned },
        );
      else throw taken(each.path, there.kind);
    }
    this.#change(changes);
  }

  #next = () => Math.max(Date.now(), this.changedAt + 1);

  #change(changes: readonly MockEntry[]) {
    const changed = new Map(changes.map((entry) => [entry.id, entry]));
    const next = this.entries.map((entry) => changed.get(entry.id) ?? entry);
    const known = new Set(this.entries.map(({ id }) => id));
    const after = [...next, ...changes.filter(({ id }) => !known.has(id))];
    this.#checkRoom(after.filter(({ removedAt }) => removedAt === null));
    this.changedAt = this.#next();
    this.entries = after;
  }

  #checkRoom(after: readonly MockEntry[]) {
    const { files, folders, bytes } = this.limits;
    const count = (all: readonly MockEntry[]) => ({
      files: all.filter(({ kind }) => kind === "file").length,
      folders: all.filter(({ kind }) => kind === "folder").length,
      bytes: all.reduce((sum, { size }) => sum + size, 0),
    });
    const [was, is] = [count(this.shown), count(after)];
    const over = (what: keyof typeof was) => is[what] > this.limits[what] && is[what] > was[what];
    const refuse = (words: string) => new Refused(errorCode.limitReached, words);
    if (over("files")) throw refuse(`A project holds at most ${files} files. Remove some first.`);
    if (over("folders"))
      throw refuse(`A project holds at most ${folders} folders. Remove some first.`);
    if (over("bytes")) throw refuse(`The files of a project take at most ${bytes} bytes together.`);
  }
}

export const isLibraryMethod = (method: MissionMethod): method is LibraryMethod =>
  method.startsWith("missions.library");

/** The files of every mission of the app without a server, and a way to read them. */
export function mockLibraries(stored: (attachment: string) => Bytes | undefined = () => undefined) {
  const libraries = new Map<string, MockLibrary>();
  return {
    /** Called with the id of a mission whose files changed. */
    changed: (_mission: string) => {},
    add(mission: string, files: readonly MockFile[] = []) {
      libraries.set(mission, new MockLibrary(files, stored));
    },
    of: (mission: string) => libraries.get(mission),
    put(mission: string, file: MockFile) {
      libraries.get(mission)!.put(file);
      this.changed(mission);
    },
    read(
      source: MediaSource,
      { offset, length, version }: { offset: number; length: number; version?: string },
    ): Outcome<MediaPart & { file: MockEntry }> {
      const file =
        "mission" in source &&
        libraries.get(source.mission)?.entries.find(({ id }) => id === source.file);
      if (!file || file.version === null)
        return failed("This file is not available.", errorCode.notFound);
      if (version !== undefined && version !== file.version)
        return failed("This file changed.", errorCode.changed);
      return ok({
        file,
        bytes: file.bytes.slice(offset, offset + length),
        size: file.size,
        version: file.version,
      });
    },
  };
}
export type MockLibraries = ReturnType<typeof mockLibraries>;

const picture = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNkYPj/n4GBgYGJAQoAHgQCAZ2eE2gAAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** A folder, a pinned file, a picture, a table that a thread made, and one that was removed. */
export function sampleLibrary(
  now: number,
  maker: { thread: { id: string; title: string }; session: string },
): MockFile[] {
  const ago = (minutes: number) => now - minutes * 60_000;
  return [
    {
      path: "brief.md",
      content: "# What the friends need\n\nIt has to work without help.\n",
      pinned: true,
      at: ago(2000),
    },
    { path: "Drinks", at: ago(1500) },
    { path: "Drinks/menu.txt", content: "Tea\nCoffee\n", at: ago(1500) },
    { path: "logo.png", content: picture, at: ago(600) },
    { path: "cups.csv", content: "Cup,Size\nSmall,200\nLarge,350\n", at: ago(43), ...maker },
    { path: "old-plan.txt", content: "Start in May.\n", at: ago(3000), removedAt: ago(90) },
  ];
}
