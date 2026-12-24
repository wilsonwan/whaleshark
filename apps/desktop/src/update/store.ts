import { isRecord } from "../record.ts";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { readBoundedBytes } from "../bounded-file";
import { newer, release, type Offer } from "./feed";

export interface Attempt extends Offer {
  name: string;
  directory: string;
  original: string;
  file: string;
  pending: boolean;
}

export interface WindowsAttempt {
  source: string;
  version: string;
  token: string;
  root: string;
  folder?: string;
  installer?: string;
  inventory?: string;
}

function id(value: unknown) {
  return typeof value === "string" && /^\d+:\d+:\d+$/.test(value);
}

function validWindows(value: unknown): value is WindowsAttempt {
  if (
    !isRecord(value) ||
    typeof value.version !== "string" ||
    typeof value.source !== "string" ||
    !newer(value.version, value.source) ||
    !id(value.root) ||
    typeof value.token !== "string" ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value.token)
  )
    return false;
  const count = Object.keys(value).length;
  if (count === 4) return true;
  if (!id(value.folder) || !id(value.installer)) return false;
  if (count === 6) return true;
  return (
    count === 7 && typeof value.inventory === "string" && /^[a-f0-9]{64}$/.test(value.inventory)
  );
}

interface Saved {
  windows?: WindowsAttempt;
  automatic: boolean;
  started?: number;
  attempt?: Attempt;
  installed?: string;
}

const limit = 16384;

/** What the last check found. A download first asks again, so nothing here says what to run. */
export interface Found {
  version: string;
  checked: number;
}

function validFound(value: unknown): value is Found {
  return (
    isRecord(value) &&
    release(value.version) &&
    typeof value.checked === "number" &&
    Number.isSafeInteger(value.checked) &&
    value.checked >= 0
  );
}

function validAttempt(value: unknown): value is Attempt {
  return (
    isRecord(value) &&
    Object.keys(value).length === 7 &&
    release(value.version) &&
    typeof value.digest === "string" &&
    /^[a-f0-9]{64}$/.test(value.digest) &&
    typeof value.name === "string" &&
    /^\.whaleshark-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.part$/.test(value.name) &&
    id(value.directory) &&
    id(value.original) &&
    id(value.file) &&
    value.original !== value.file &&
    typeof value.pending === "boolean"
  );
}

function validSaved(value: unknown): value is Saved {
  if (
    !isRecord(value) ||
    typeof value.automatic !== "boolean" ||
    Object.keys(value).some(
      (key) => !["automatic", "started", "attempt", "installed", "windows"].includes(key),
    ) ||
    (value.started !== undefined &&
      (typeof value.started !== "number" ||
        !Number.isSafeInteger(value.started) ||
        value.started < 0)) ||
    (value.installed !== undefined && !release(value.installed)) ||
    (value.windows !== undefined && !validWindows(value.windows)) ||
    (value.attempt !== undefined && !validAttempt(value.attempt))
  )
    return false;
  return true;
}

export class UpdateStore {
  readonly path: string;
  readonly folder: string;
  /** Apart from the rest, which an older version of the app reads and refuses when it grows. */
  readonly #found: string;
  constructor(folder: string) {
    this.folder = folder;
    this.path = join(folder, "update.json");
    this.#found = join(folder, "update-found.json");
  }

  read(): Saved {
    const value = readJson(this.path);
    if (value === undefined) return { automatic: true };
    if (!validSaved(value)) throw Error();
    return value;
  }

  /**
    Reads what is saved at the start of the app. A file that cannot be used is put aside as
    `update.json.damaged`, and a new one keeps the choice about automatic checks where that can
    still be read. Throws when the file or its folder cannot be reached or written.
  */
  start(): Saved {
    try {
      return this.read();
    } catch (error) {
      if (error instanceof Error && "syscall" in error) throw error;
      const automatic = !this.#turnedOff();
      const damaged = this.path + ".damaged";
      renameSync(this.path, damaged);
      try {
        this.save({ automatic });
      } catch (failure) {
        renameSync(damaged, this.path);
        throw failure;
      }
      return { automatic };
    }
  }

  #turnedOff() {
    try {
      return /"automatic"\s*:\s*false/.test(readBoundedBytes(this.path, limit).toString());
    } catch {
      return false;
    }
  }

  /** Undefined when nothing was found, and when what is there cannot be read. */
  found(): Found | undefined {
    try {
      const value = readJson(this.#found);
      return validFound(value) ? value : undefined;
    } catch {
      return;
    }
  }

  /** Keeps what a check found, or forgets it. The app works on without it when that fails. */
  keepFound(found: Found | undefined) {
    try {
      if (!found) return rmSync(this.#found, { force: true });
      mkdirSync(this.folder, { recursive: true, mode: 0o700 });
      atomicWrite(this.#found, JSON.stringify(found));
    } catch {
      return;
    }
  }

  save(change: Partial<Saved>) {
    const text = JSON.stringify({ ...this.read(), ...change });
    if (Buffer.byteLength(text) > limit) throw Error();
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    atomicWrite(this.path, text);
  }
}

/** Undefined when there is no file. */
function readJson(path: string): unknown {
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return;
  if (!file.isFile() || file.nlink !== 1 || !(file.mode & 0o200)) throw Error();
  const bytes = readBoundedBytes(path, limit);
  return JSON.parse(new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(bytes));
}

export function atomicWrite(path: string, text: string) {
  const temp = path + "." + randomUUID();
  const fd = openSync(temp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
}
