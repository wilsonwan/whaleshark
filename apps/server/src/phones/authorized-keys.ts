import { folderMode, tightenFolder, owned } from "../private-files.ts";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fchownSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  type Stats,
} from "node:fs";
import { join } from "node:path";
import { isSystemError, osReason } from "../exit.ts";
import { createPartial, writeBytes } from "../stored-files.ts";
import { parseOwnLine, type OwnLine } from "./key-lines.ts";

export const maxKeysFileBytes = 1024 * 1024;
const attempts = 20;
const othersCanWrite = 0o022;
const ownerCanWrite = 0o200;

/** The file cannot be read or changed. The message says why to a person. */
export class KeysFileError extends Error {}

export interface AuthorizedKeysOptions {
  /** The folder that holds `.ssh`. */
  home: string;
  uid: number;
  instance: string;
  /** Tests only: runs before the file is replaced, and after. */
  step?: (step: "before" | "after") => void;
}

export interface KeysChange {
  remove?: (line: OwnLine) => boolean;
  add?: string | OwnLine;
}

interface KeyLines {
  own: OwnLine[];
  hasElsewhere: (key: string) => boolean;
}

export type KeyStore = Pick<AuthorizedKeys, "read" | "change" | "removePartials">;

export type Edit = KeysChange | ((lines: KeyLines) => Pick<KeysChange, "remove">);

interface Held {
  fd: number;
  text: string;
  stats: Stats;
}

/**
 * The person's `~/.ssh/authorized_keys`. Only whole lines that `parseOwnLine` accepts are ever
 * removed, and every other byte stays as it was.
 */
export class AuthorizedKeys {
  readonly path: string;
  #folder: string;
  #options: AuthorizedKeysOptions;
  #partialPrefix: string;

  constructor(options: AuthorizedKeysOptions) {
    this.#options = options;
    this.#folder = join(options.home, ".ssh");
    this.path = join(this.#folder, "authorized_keys");
    this.#partialPrefix = `.authorized_keys.whaleshark-${options.instance}-`;
  }

  /** The lines this server wrote, and the keys on lines it did not write. */
  read(): KeyLines {
    const held = this.#open();
    if (!held) return { own: [], hasElsewhere: () => false };
    closeSync(held.fd);
    return this.#lines(held.text);
  }

  #lines(text: string): KeyLines {
    const own: OwnLine[] = [];
    const others: string[] = [];
    for (const line of text.split("\n")) {
      const parsed = parseOwnLine(line, this.#options.instance);
      if (parsed) own.push(parsed);
      else if (!line.trimStart().startsWith("#")) others.push(line);
    }
    return { own, hasElsewhere: (key) => others.some((line) => line.includes(key)) };
  }

  /** A callback decides removals again on each competing edit. It cannot add lines. */
  change(change: Edit): void {
    try {
      this.#change(change);
    } catch (error) {
      if (error instanceof KeysFileError || !isSystemError(error)) throw error;
      throw new KeysFileError(`Whaleshark cannot change ${this.path}: ${osReason(error)}.`);
    }
  }

  /** Removes the partial files of a server that ended while it wrote. */
  removePartials(): void {
    let names: string[];
    try {
      names = readdirSync(this.#folder);
    } catch {
      return;
    }
    for (const name of names)
      if (name.startsWith(this.#partialPrefix)) rmSync(join(this.#folder, name), { force: true });
  }

  #change(change: Edit): void {
    let missed: { written: string; found: string } | undefined;
    for (let attempt = 0; attempt < attempts; attempt++) {
      this.#checkFolder(typeof change !== "function" && change.add !== undefined);
      const held = this.#open();
      try {
        const current = held?.text ?? "";
        const base = missed && missed.written === current ? missed.found : current;
        const edit = typeof change === "function" ? change(this.#lines(base)) : change;
        const next = this.#edited(base, edit);
        if (next === current) return;
        if (!this.#replace(held, next)) continue;
        this.#options.step?.("after");
        if (!held) return;
        // Something that had the old file open can still have written to it, as `>>` does.
        const found = readAll(held.fd);
        if (found === held.text) return;
        missed = { written: next, found };
      } finally {
        if (held) closeSync(held.fd);
      }
    }
    throw new KeysFileError(
      `Something else keeps changing ${this.path}, so Whaleshark did not change it. Try again.`,
    );
  }

  #edited(text: string, { remove, add }: KeysChange): string {
    const lines = text.split("\n").filter((line) => {
      const own = parseOwnLine(line, this.#options.instance);
      return !own || !remove?.(own);
    });
    if (add !== undefined) {
      if (typeof add !== "string") throw new KeysFileError("Expected an authorized_keys line.");
      if (lines.at(-1) === "") lines.splice(-1, 0, add);
      else lines.push(add);
    }
    return lines.join("\n");
  }

  #checkFolder(create: boolean): void {
    const folder = this.#folder;
    let stats = statsOf(folder);
    if (!stats) {
      if (!create) return;
      mkdirSync(folder, { mode: folderMode(folder) });
      tightenFolder(folder);
      stats = lstatSync(folder);
    }
    if (stats.isSymbolicLink()) throw new KeysFileError(`${folder} is a link to another folder.`);
    if (!stats.isDirectory()) throw new KeysFileError(`${folder} is not a folder.`);
    if (!owned(stats, this.#options.uid))
      throw new KeysFileError(`${folder} belongs to another user.`);
    if (!(stats.mode & ownerCanWrite)) throw new KeysFileError(`${folder} is read-only.`);
    if (create && stats.mode & othersCanWrite)
      chmodSync(folder, stats.mode & 0o7777 & ~othersCanWrite);
  }

  #open(): Held | undefined {
    const stats = statsOf(this.path);
    if (!stats) return undefined;
    if (stats.isSymbolicLink() || (stats.isFile() && stats.nlink > 1))
      throw new KeysFileError(`${this.path} is a link to another file.`);
    if (!stats.isFile()) throw new KeysFileError(`${this.path} is not a file.`);
    if (!owned(stats, this.#options.uid))
      throw new KeysFileError(`${this.path} belongs to another user.`);
    if (stats.size > maxKeysFileBytes)
      throw new KeysFileError(`${this.path} is too large for Whaleshark to change.`);
    let fd: number;
    try {
      fd = openSync(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      throw new KeysFileError(`Whaleshark cannot read ${this.path}: ${osReason(error)}.`);
    }
    try {
      return { fd, text: readAll(fd), stats: fstatSync(fd) };
    } catch (error) {
      closeSync(fd);
      throw error;
    }
  }

  /** False when the file is no longer as it was held. */
  #replace(held: Held | undefined, text: string): boolean {
    if (held && !(held.stats.mode & ownerCanWrite))
      throw new KeysFileError(`${this.path} is read-only.`);
    const partial = join(this.#folder, this.#partialPrefix + randomBytes(8).toString("hex"));
    const fd = createPartial(partial);
    try {
      try {
        writeBytes(fd, Buffer.from(text, "latin1"));
        if (held) {
          if (held.stats.gid !== fstatSync(fd).gid) fchownSync(fd, -1, held.stats.gid);
          fchmodSync(fd, held.stats.mode & 0o7777 & ~othersCanWrite);
        }
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      this.#options.step?.("before");
      if (held) {
        if (!this.#unchanged(held)) return false;
        renameSync(partial, this.path);
      } else {
        try {
          linkSync(partial, this.path);
        } catch (error) {
          if (isSystemError(error) && error.code === "EEXIST") return false;
          throw error;
        }
      }
    } finally {
      rmSync(partial, { force: true });
    }
    syncFolder(this.#folder);
    return true;
  }

  #unchanged(held: Held): boolean {
    const now = this.#open();
    if (!now) return false;
    closeSync(now.fd);
    return (
      now.stats.dev === held.stats.dev &&
      now.stats.ino === held.stats.ino &&
      now.stats.mode === held.stats.mode &&
      now.text === held.text
    );
  }
}

function statsOf(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return undefined;
    throw new KeysFileError(`Whaleshark cannot read ${path}: ${osReason(error)}.`);
  }
}

/** One character for each byte, so that text in any encoding survives. */
function readAll(fd: number): string {
  const bytes = Buffer.alloc(maxKeysFileBytes + 1);
  let length = 0;
  for (;;) {
    const read = readSync(fd, bytes, length, bytes.length - length, length);
    length += read;
    if (length > maxKeysFileBytes)
      throw new KeysFileError("authorized_keys is too large for Whaleshark to change.");
    if (read === 0) return bytes.toString("latin1", 0, length);
  }
}

function syncFolder(folder: string): void {
  const fd = openSync(folder, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
