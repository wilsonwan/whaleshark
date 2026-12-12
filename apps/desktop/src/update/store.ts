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
import { release, type Offer } from "./feed";

export interface Attempt extends Offer {
  name: string;
  directory: string;
  original: string;
  file: string;
  pending: boolean;
}

interface Saved {
  automatic: boolean;
  started?: number;
  attempt?: Attempt;
  installed?: string;
}

const limit = 16384;

function validAttempt(value: Attempt) {
  const id = (value: unknown) => typeof value === "string" && /^\d+:\d+:\d+$/.test(value);
  return (
    value &&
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
    const value: Saved = JSON.parse(
      new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(bytes),
    );
    if (
      !value ||
      typeof value.automatic !== "boolean" ||
      Object.keys(value).some(
        (key) => !["automatic", "started", "attempt", "installed"].includes(key),
      ) ||
      (value.started !== undefined &&
        (!Number.isSafeInteger(value.started) || value.started < 0)) ||
      (value.installed !== undefined && !release(value.installed)) ||
      (value.attempt !== undefined && !validAttempt(value.attempt))
    )
      throw Error();
    return value;
  }

  save(change: Partial<Saved>) {
    const text = JSON.stringify({ ...this.read(), ...change });
    if (Buffer.byteLength(text) > limit) throw Error();
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    const temp = this.path + "." + randomUUID();
    const fd = openSync(temp, "wx", 0o600);
    try {
      try {
        writeFileSync(fd, text);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, this.path);
    } catch (error) {
      unlinkSync(temp);
      throw error;
    }
  }
}
