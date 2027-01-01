import { openPrivate, windowsFiles } from "../private-files.ts";
import { createHash } from "node:crypto";
import { closeSync, constants, fchmodSync, lstatSync, readdirSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  isLeftOutOfLibrary,
  legacyAttachmentLimits,
  mediaTypeFor,
  missionLibraryPathSchema,
  missionLimits,
  type MissionLibraryEntry,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import type { Attachments, WriteBytes } from "../attachments/attachments.ts";
import { kindOf } from "../attachments/kinds.ts";
import { fileNameOf } from "../attachments/names.ts";
import { preparePrivateFolder, syncDirectory } from "../backup.ts";
import { bestEffort } from "../best-effort.ts";
import { isSystemError, osReason } from "../exit.ts";
import { wholeCharactersEnd } from "../files-read.ts";
import { freeSpace, roomFrom, storageFull } from "../full-disk.ts";
import { MethodError } from "../method-error.ts";
import { inDurableTransaction } from "../session-store.ts";
import { ActionError } from "../sessions.ts";
import { createPartial, finishPartial, removeStored, writeBytes } from "../stored-files.ts";
import type { SessionClock } from "../timeline.ts";
import { LibraryStore, type LibraryRow } from "./library-store.ts";
import { tooMany, type ListedFile } from "./library-words.ts";
import { newId } from "./store.ts";

const mebibyte = 1024 * 1024;

/** What one library shows at most, and how much it hides before agents can add nothing more. */
export interface LibraryLimits {
  files: number;
  folders: number;
  bytes: number;
  fileBytes: number;
  hiddenBytes: number;
}

export const libraryLimits: LibraryLimits = {
  files: missionLimits.library,
  folders: missionLimits.libraryFolders,
  bytes: missionLimits.libraryBytes,
  fileBytes: legacyAttachmentLimits.fileBytes,
  hiddenBytes: 4 * 1024 * mebibyte,
};

/** The shortest time between two entities of a mission that say that its library changed. */
export const announceMs = 500;

export interface LibraryOptions {
  dataDir: string;
  uid: number | undefined;
  attachments: Pick<
    Attachments,
    "stored" | "readPart" | "hold" | "release" | "takeOver" | "removeFiles"
  >;
  limits?: LibraryLimits;
  write?: WriteBytes;
  free?: typeof freeSpace;
}

type Titles = Pick<ReadonlyMap<string, string>, "get">;

interface Around extends LibraryOptions {
  db: DatabaseSync;
  clock: SessionClock;
  log: (line: string) => void;
  /** Throws when there is no such mission. */
  find: (mission: string) => void;
  /** Throws when the mission may not change. */
  active: (mission: string) => void;
  /** The titles of the threads of a mission, by their id. */
  titles: (mission: string) => Titles;
  changed: (mission: string, rows: readonly LibraryRow[]) => void;
  publish: (mission: string) => void;
}

interface Adding {
  path: string;
  replace?: boolean | undefined;
  agent?: { part: string | null; session: string };
  upload?: { id: string; owner: object };
  signal?: AbortSignal;
}

const partial = /^[A-Za-z0-9_-]{22}\.part$/u;
const entryFolder = /^[A-Za-z0-9_-]{22}$/u;
const pieceBytes = mebibyte;
const headBytes = 64 * 1024;
const firstLineLength = 200;
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
const textTypes = new Map([
  ["html", "text/html"],
  ["htm", "text/html"],
  ["md", "text/markdown"],
  ["markdown", "text/markdown"],
  ["csv", "text/csv"],
  ["json", "application/json"],
  ["svg", "image/svg+xml"],
]);

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

function foldersOf(path: string): string[] {
  const names = path.split("/");
  return names.slice(1).map((_, index) => names.slice(0, index + 1).join("/"));
}

const byDepth = (a: LibraryRow, b: LibraryRow) =>
  a.path.split("/").length - b.path.split("/").length || (a.path < b.path ? -1 : 1);

const noEntry = () =>
  new ActionError(errorCode.notFound, "The project has no such file or folder.");
const notStored = () =>
  new ActionError(errorCode.notFound, "This file of the project is no longer stored.");

function checkSignal(signal: AbortSignal | undefined) {
  if (signal?.aborted) throw new MethodError(errorCode.requestClosed, "The call was cancelled.");
}

function taken(path: string, kind: string) {
  return new ActionError(
    errorCode.conflict,
    kind === "folder"
      ? `The project already has a folder “${path}”.`
      : `The project already has a file “${path}”.`,
  );
}

/** What to show a file by, from its name and at most its first 64 KiB. */
export function describeFile(name: string, head: Buffer, size: number) {
  const known =
    kindOf(head).mediaType ??
    (head.subarray(0, 5).toString("latin1") === "%PDF-" ? "application/pdf" : mediaTypeFor(name));
  if (known) return { mediaType: known, firstLine: "" };
  const start = head.subarray(0, headBytes);
  let text: string;
  try {
    text = strictUtf8.decode(
      start.length < size ? start.subarray(0, wholeCharactersEnd(start)) : start,
    );
  } catch {
    return { mediaType: null, firstLine: "" };
  }
  if (text.includes("\0")) return { mediaType: null, firstLine: "" };
  const line = text.split(/[\r\n\u2028\u2029]/u).find((each) => each.trim() !== "") ?? "";
  return {
    mediaType: textTypes.get(/\.([^.]+)$/u.exec(name)?.[1]?.toLowerCase() ?? "") ?? "text/plain",
    firstLine: Array.from(line.trim().slice(0, 2 * firstLineLength + 1))
      .slice(0, firstLineLength)
      .join(""),
  };
}

/** The files that a mission keeps for all its sessions. Nothing here deletes one that was added. */
export class Library {
  readonly #options: Around;
  readonly #limits: LibraryLimits;
  readonly #store: LibraryStore;
  readonly #root: string;
  readonly #announced = new Map<string, { timer: unknown; changedAgain: boolean }>();
  #closed = false;

  constructor(options: Around) {
    this.#options = options;
    this.#limits = options.limits ?? libraryLimits;
    this.#store = new LibraryStore(options.db);
    this.#root = join(options.dataDir, "missions");
  }

  /** Removes what a crash left half written. Every other file stays, also one that no entry names. */
  start(): void {
    const { log } = this.#options;
    let removed = 0;
    let unknown = 0;
    const read = (folder: string) => {
      try {
        return readdirSync(folder);
      } catch (error) {
        if (!isSystemError(error) || (error.code !== "ENOENT" && error.code !== "ENOTDIR"))
          log(`Cannot look through the files of the projects: ${osReason(error)}`);
        return [];
      }
    };
    for (const mission of read(this.#root)) {
      const folder = this.#folder(mission);
      for (const name of read(folder)) {
        if (partial.test(name)) removed += Number(this.#remove(join(folder, name)));
        else if (entryFolder.test(name) && !this.#store.find(mission, name)) unknown++;
      }
    }
    if (removed || unknown)
      log(
        `The files of the projects: removed ${removed} that were half written, kept ${unknown} that no project names`,
      );
  }

  close(): void {
    this.#closed = true;
    for (const { timer } of this.#announced.values()) this.#options.clock.clearTimeout(timer);
    this.#announced.clear();
  }

  state(mission: string) {
    return this.#store.state(mission);
  }

  /** The files that are shown, the pinned ones first, then the newest. */
  files(mission: string): (LibraryRow & ListedFile)[] {
    const shown = this.#store.shown(mission);
    const titles = this.#options.titles(mission);
    const pinned = new Set(shown.filter((row) => row.pinned).map(({ path }) => path));
    const files = shown
      .filter(({ kind }) => kind === "file")
      .map((row) => ({
        ...row,
        pinned: row.pinned || foldersOf(row.path).some((folder) => pinned.has(folder)),
        by:
          row.origin === "person"
            ? ("person" as const)
            : row.part === null
              ? ("coordinator" as const)
              : { thread: titles.get(row.part) },
      }));
    return [...files.filter((row) => row.pinned), ...files.filter((row) => !row.pinned)];
  }

  hasFolder(mission: string, path: string): boolean {
    return this.#store
      .shown(mission)
      .some((row) => row.kind === "folder" && row.path === path.normalize("NFC"));
  }

  fileAt(mission: string, path: string): LibraryRow {
    const row = this.#store.shown(mission).find((row) => row.path === path.normalize("NFC"));
    if (!row) throw new ActionError(errorCode.notFound, "The project has no file with that path.");
    if (row.kind !== "file")
      throw new ActionError(errorCode.notAFile, "This is a folder of the project, not a file.");
    return row;
  }

  /** Where the bytes of a file lie. They must only be read. */
  pathOf(mission: string, { id, path }: LibraryRow): string {
    return join(this.#folder(mission), id, fileNameOf(nameOf(path)));
  }

  async readRow(mission: string, row: LibraryRow, offset: number, length: number): Promise<Buffer> {
    const file = await openPrivate(
      this.pathOf(mission, row),
      constants.O_RDONLY | constants.O_NONBLOCK,
    ).catch(() => {
      throw notStored();
    });
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size !== row.size) throw notStored();
      const wanted = Math.max(0, Math.min(length, row.size - offset));
      const { buffer, bytesRead } = await file.read(Buffer.alloc(wanted), 0, wanted, offset);
      return buffer.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  }

  async media(
    source: { mission: string; file: string },
    offset: number,
    length: number,
    version?: string,
  ): Promise<Result<"media.read">> {
    this.#options.find(source.mission);
    const row = this.#store.find(source.mission, source.file);
    if (row?.kind !== "file" || row.hash === null) throw noEntry();
    if (version !== undefined && version !== row.hash)
      throw new MethodError(errorCode.changed, "This file changed.");
    const bytes = await this.readRow(source.mission, row, offset, length);
    return { size: row.size, version: row.hash, data: bytes.toString("base64") };
  }

  list({ id }: ParsedParams<"missions.library">): Result<"missions.library"> {
    this.#options.find(id);
    const shown = this.#store.shown(id);
    const { files, folders, bytes, fileBytes } = this.#limits;
    const titles = this.#options.titles(id);
    return {
      entries: shown.map((row) => this.#entry(id, row, titles)),
      bytes: shown.reduce((sum, { size }) => sum + size, 0),
      limits: { files, folders, bytes, fileBytes },
    };
  }

  removed({
    id,
    before = Number.MAX_SAFE_INTEGER,
    limit = missionLimits.libraryPage,
  }: ParsedParams<"missions.libraryRemoved">): Result<"missions.libraryRemoved"> {
    this.#options.find(id);
    const rows = this.#store.removed(id, before, limit + 1);
    const page = rows.slice(0, limit);
    const titles = this.#options.titles(id);
    return {
      entries: page.map(({ files, ...row }) => ({ ...this.#entry(id, row, titles), files })),
      next: rows.length > limit ? page.at(-1)!.removedAt : null,
    };
  }

  /** Takes a stored attachment over, or a copy of it when a message has it. */
  async add({
    id,
    attachment,
    path: given,
    replace,
    fromFolder,
  }: ParsedParams<"missions.libraryAdd">): Promise<Result<"missions.libraryAdd">> {
    const { attachments } = this.#options;
    this.#options.active(id);
    const path = this.#normal(given);
    if (fromFolder && isLeftOutOfLibrary(path)) return { entry: null };
    const earlier = () => {
      const row = this.#shown(id).get(path);
      return row?.attachment === attachment ? { entry: this.#entry(id, row) } : undefined;
    };
    const before = earlier();
    if (before) return before;
    const stored = attachments.stored(attachment);
    if (!stored)
      throw new ActionError(errorCode.notFound, "This upload is no longer stored. Add it again.");
    const { size } = stored;
    async function* pieces() {
      for (let from = 0; from < size;) {
        const { bytes } = await attachments.readPart(attachment, from, pieceBytes);
        if (!bytes.length) return;
        from += bytes.length;
        yield bytes;
      }
    }
    const owner = {};
    attachments.hold(owner, [attachment]);
    try {
      const upload = { id: attachment, owner };
      const { row } = await this.keep(id, { path, replace, upload }, size, pieces());
      return { entry: this.#entry(id, row) };
    } catch (error) {
      const byTheSameCall = this.#closed ? undefined : earlier();
      if (byTheSameCall) return byTheSameCall;
      throw error;
    } finally {
      attachments.release(owner);
    }
  }

  /**
   * Copies a file into the library: either all of it is there afterwards with its entry, or nothing.
   * The same bytes at the same path leave the entry that is there.
   */
  async keep(
    mission: string,
    adding: Adding,
    size: number,
    pieces: AsyncIterable<Uint8Array>,
  ): Promise<{ row: LibraryRow; replaced: boolean }> {
    const { dataDir, free = freeSpace, uid, write } = this.#options;
    this.#options.active(mission);
    const path = this.#normal(adding.path);
    if (size > this.#limits.fileBytes)
      throw new ActionError(errorCode.limitReached, tooMany.fileBytes(this.#limits));
    const mayBeThere = this.#shown(mission).get(path)?.size === size;
    if (!mayBeThere) this.#plan(mission, path, adding, size);
    if (free(dataDir) - size < roomFrom) throw storageFull();
    const id = newId();
    const folder = this.#folder(mission);
    const part = join(folder, `${id}.part`);
    let fd: number | undefined;
    const written = <T>(work: () => T): T => {
      try {
        return work();
      } catch (error) {
        throw this.#writeError(error);
      }
    };
    try {
      fd = written(() => {
        const what = "folder for the files of a project";
        for (const each of [this.#root, join(this.#root, mission), folder])
          preparePrivateFolder(each, uid, what);
        return createPartial(part);
      });
      const target = fd;
      const hash = createHash("sha256");
      const head: Uint8Array[] = [];
      let length = 0;
      for await (const piece of pieces) {
        checkSignal(adding.signal);
        if (length < headBytes) head.push(piece.subarray(0, headBytes - length));
        length += piece.length;
        if (length > size) break;
        hash.update(piece);
        written(() => writeBytes(target, piece, write ?? writeSync));
      }
      checkSignal(adding.signal);
      if (length !== size)
        throw new ActionError(errorCode.changed, "The file changed while it was read. Try again.");
      if (this.#closed) throw new MethodError(errorCode.requestClosed, "The server is stopping.");
      const digest = hash.digest("hex");
      this.#options.active(mission);
      const same = this.#shown(mission).get(path);
      if (same?.hash === digest && this.isStored(mission, same)) {
        if (adding.upload)
          this.#write(adding.upload, () =>
            this.#store.setAttachment(mission, same.id, adding.upload!.id),
          );
        return { row: same, replaced: false };
      }
      const { old, folders } = this.#plan(mission, path, adding, size);
      const row: LibraryRow = {
        ...this.#row(id, "file", path, adding),
        size,
        hash: digest,
        ...describeFile(nameOf(path), Buffer.concat(head), size),
        pinned: old?.pinned ?? false,
      };
      fd = undefined;
      written(() => {
        try {
          if (!windowsFiles()) fchmodSync(target, 0o400);
        } catch (error) {
          closeSync(target);
          throw error;
        }
        finishPartial(target, size, part, this.pathOf(mission, row), join(folder, id));
        syncDirectory(this.#root);
        syncDirectory(dataDir);
      });
      this.#change(
        mission,
        (at) => [
          ...folders.map((each) => ({
            ...this.#row(newId(), "folder", each, adding),
            updated: at,
          })),
          ...(old ? [{ ...old, removedAt: at, replacedBy: id, updated: at }] : []),
          { ...row, updated: at },
        ],
        adding.upload,
      );
      return { row, replaced: old !== undefined };
    } catch (error) {
      bestEffort(() => {
        if (!this.#store.find(mission, id)) this.#remove(join(folder, id));
      });
      throw error;
    } finally {
      if (fd !== undefined) {
        const target = fd;
        bestEffort(() => closeSync(target));
      }
      this.#remove(part);
    }
  }

  addFolder({
    id,
    path: given,
  }: ParsedParams<"missions.libraryFolder">): Result<"missions.libraryFolder"> {
    this.#options.active(id);
    const path = this.#normal(given);
    const shown = this.#shown(id);
    const there = shown.get(path);
    if (there) throw taken(path, there.kind);
    const rows = [...this.#missingFolders(shown, path), path].map((each) =>
      this.#row(newId(), "folder", each, { path }),
    );
    this.#checkRoom(shown, [...shown.values(), ...rows], 0);
    this.#change(id, (at) => rows.map((row) => ({ ...row, updated: at })));
    return { entry: this.#entry(id, rows.at(-1)!) };
  }

  pin({ id, entry, pinned }: ParsedParams<"missions.libraryPin">): Result<"missions.libraryPin"> {
    this.#options.active(id);
    const row = this.#store.find(id, entry);
    if (!row || row.removedAt !== null) throw noEntry();
    if (row.pinned !== pinned)
      this.#change(id, (at) => [Object.assign(row, { pinned, updated: at })]);
    return { entry: this.#entry(id, row) };
  }

  remove({
    id,
    entry,
    removed,
    replace,
  }: ParsedParams<"missions.libraryRemove">): Result<"missions.libraryRemove"> {
    this.#options.active(id);
    const row = this.#store.find(id, entry);
    if (!row) throw noEntry();
    if (!removed) return { entry: this.#entry(id, this.#bringBack(id, row, replace)) };
    if (row.removedAt === null)
      this.#change(id, (at) => {
        const gone = { removedAt: at, updated: at };
        return [
          Object.assign(row, gone),
          ...this.#store
            .shown(id)
            .filter(({ path }) => path.startsWith(`${row.path}/`))
            .map((each) => ({ ...each, ...gone, removedWith: row.id })),
        ];
      });
    return { entry: this.#entry(id, row) };
  }

  #bringBack(mission: string, row: LibraryRow, replace: boolean | undefined): LibraryRow {
    if (row.removedAt === null) return row;
    if (row.kind === "folder" && row.replacedBy !== null) {
      const joined = this.#store.find(mission, row.replacedBy);
      return joined ? this.#bringBack(mission, joined, replace) : row;
    }
    const group = [
      row,
      ...this.#store
        .wentWith(mission, row.removedWith ?? row.id)
        .filter(({ path }) => path.startsWith(`${row.path}/`)),
    ].sort(byDepth);
    const before = this.#shown(mission);
    const after = new Map(before);
    const back = { removedAt: null, removedWith: null, replacedBy: null };
    const hidden: ((at: number) => LibraryRow)[] = [];
    let result = row;
    for (const each of group) {
      for (const path of this.#missingFolders(after, each.path))
        after.set(path, this.#row(newId(), "folder", path, { path }));
      const there = after.get(each.path);
      if (!there) after.set(each.path, { ...each, ...back });
      else if (each.kind === "folder" && there.kind === "folder")
        hidden.push((at) => ({ ...each, removedWith: null, replacedBy: there.id, updated: at }));
      else if (replace && each.kind === there.kind) {
        hidden.push((at) => ({ ...there, removedAt: at, replacedBy: each.id, updated: at }));
        after.set(each.path, { ...each, ...back, pinned: there.pinned });
      } else throw taken(each.path, there.kind);
      if (each === row) result = after.get(each.path)!;
    }
    const brought = [...after.values()].filter((each) => before.get(each.path) !== each);
    this.#checkRoom(
      before,
      [...after.values()],
      brought.reduce((sum, { size }) => sum + size, 0),
    );
    this.#change(mission, (at) => [
      ...hidden.map((hide, index) => hide(at + index)),
      ...brought.map((each) => ({ ...each, updated: at })),
    ]);
    return result;
  }

  #folder(mission: string): string {
    return join(this.#root, mission, "library");
  }

  #shown(mission: string): Map<string, LibraryRow> {
    return new Map(this.#store.shown(mission).map((row) => [row.path, row]));
  }

  #normal(given: string): string {
    const { success, data } = missionLibraryPathSchema.safeParse(given.normalize("NFC"));
    if (!success)
      throw new ActionError(
        errorCode.invalidParams,
        `Give a path of at most ${missionLimits.libraryPath} characters: a name, or up to ${missionLimits.libraryDepth} names with / between them`,
      );
    return data;
  }

  #row(id: string, kind: "file" | "folder", path: string, { agent, upload }: Adding) {
    const now = this.#options.clock.now();
    return {
      id,
      kind,
      path,
      size: 0,
      hash: null,
      mediaType: null,
      firstLine: "",
      origin: agent ? "agent" : "person",
      part: agent?.part ?? null,
      session: agent?.session ?? null,
      attachment: (kind === "file" && upload?.id) || null,
      pinned: false,
      created: now,
      updated: now,
      removedAt: null,
      removedWith: null,
      replacedBy: null,
    } satisfies LibraryRow;
  }

  #entry(
    mission: string,
    row: LibraryRow,
    titles = this.#options.titles(mission),
  ): MissionLibraryEntry {
    const { id, kind, path, size, hash, mediaType, firstLine, pinned, origin, part, session } = row;
    const title = part === null ? undefined : titles.get(part);
    return {
      id,
      kind,
      path,
      size,
      version: hash,
      mediaType,
      firstLine,
      pinned,
      origin,
      thread: part === null || title === undefined ? null : { id: part, title },
      session,
      createdAt: row.created,
      removedAt: row.removedAt,
      replacedBy: row.replacedBy,
    };
  }

  #missingFolders(shown: ReadonlyMap<string, LibraryRow>, path: string): string[] {
    return foldersOf(path).filter((folder) => {
      const there = shown.get(folder);
      if (there && there.kind !== "folder") throw taken(folder, there.kind);
      return !there;
    });
  }

  #plan(mission: string, path: string, { agent, replace }: Adding, size: number) {
    const shown = this.#shown(mission);
    const old = shown.get(path);
    const folders = this.#missingFolders(shown, path);
    if (old && (!replace || old.kind !== "file")) throw taken(path, old.kind);
    if (old && agent && old.origin !== "agent")
      throw new ActionError(
        errorCode.notAllowed,
        "The person added the file with this path, so you cannot replace it. Choose another name",
      );
    if (agent && this.#store.hiddenBytes(mission) >= this.#limits.hiddenBytes)
      throw new ActionError(errorCode.limitReached, tooMany.hiddenBytes(this.#limits));
    this.#checkRoom(
      shown,
      [
        ...[...shown.values()].filter((row) => row !== old),
        ...folders.map(() => ({ kind: "folder", size: 0 })),
        { kind: "file", size },
      ],
      size,
    );
    return { old, folders };
  }

  #checkRoom(
    before: ReadonlyMap<string, LibraryRow>,
    after: readonly Pick<LibraryRow, "kind" | "size">[],
    brought: number,
  ): void {
    const count = (rows: Iterable<Pick<LibraryRow, "kind" | "size">>) => {
      const sum = { files: 0, folders: 0, bytes: 0 };
      for (const { kind, size } of rows) {
        sum[kind === "folder" ? "folders" : "files"]++;
        sum.bytes += size;
      }
      return sum;
    };
    const was = count(before.values());
    const is = count(after);
    const limits = this.#limits;
    for (const what of ["files", "folders", "bytes"] as const)
      if (is[what] > limits[what] && is[what] > was[what])
        throw new ActionError(
          errorCode.limitReached,
          tooMany[what](limits, Math.max(0, limits.bytes - (is.bytes - brought))),
        );
  }

  #change(mission: string, rows: (at: number) => LibraryRow[], upload?: Adding["upload"]): void {
    const at = Math.max(this.#options.clock.now(), this.#store.state(mission).changedAt + 1);
    const changed = rows(at);
    this.#write(upload, () => {
      for (const row of changed) this.#store.save(mission, row);
    });
    this.#options.changed(mission, changed);
    this.#announce(mission);
  }

  #write(upload: Adding["upload"], change: () => void): void {
    const { attachments, db } = this.#options;
    const isTaken = inDurableTransaction(db, () => {
      change();
      return upload !== undefined && attachments.takeOver(upload.id, upload.owner);
    });
    if (isTaken) attachments.removeFiles([upload!.id]);
  }

  #announce(mission: string): void {
    const announced = this.#announced.get(mission);
    if (announced) {
      announced.changedAgain = true;
      return;
    }
    this.#options.publish(mission);
    const next = {
      changedAgain: false,
      timer: this.#options.clock.setTimeout(() => {
        this.#announced.delete(mission);
        if (next.changedAgain) this.#announce(mission);
      }, announceMs),
    };
    this.#announced.set(mission, next);
  }

  isStored(mission: string, row: LibraryRow): boolean {
    try {
      const stat = lstatSync(this.pathOf(mission, row));
      return stat.isFile() && stat.size === row.size;
    } catch {
      return false;
    }
  }

  #remove(path: string): boolean {
    return removeStored(path, (reason) =>
      this.#options.log(`Cannot remove a half written file of a project: ${reason}`),
    );
  }

  #writeError(error: unknown): MethodError {
    if (isSystemError(error) && (error.code === "ENOSPC" || error.code === "EDQUOT"))
      return storageFull();
    this.#options.log(`Cannot write a file of a project: ${osReason(error)}`);
    return new ActionError(errorCode.internal, "The file could not be stored.");
  }
}
