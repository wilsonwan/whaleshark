import { isRecord } from "../record.ts";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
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
  constructor(folder: string) {
    this.folder = folder;
    this.path = join(folder, "update.json");
  }

  read(): Saved {
    const file = lstatSync(this.path, { throwIfNoEntry: false });
    if (!file) return { automatic: true };
    if (!file.isFile() || file.nlink !== 1 || !(file.mode & 0o200)) throw Error();
    const bytes = readBoundedBytes(this.path, limit);
    const value: unknown = JSON.parse(
      new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(bytes),
    );
    if (!validSaved(value)) throw Error();
    return value;
  }

  save(change: Partial<Saved>) {
    const text = JSON.stringify({ ...this.read(), ...change });
    if (Buffer.byteLength(text) > limit) throw Error();
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    atomicWrite(this.path, text);
  }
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
