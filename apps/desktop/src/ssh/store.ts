import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { checkEntry, maxEntries, type MachineEntry } from "./entry";

export const storeFileName = "machines.json";
export const maxStoreBytes = 64 * 1024;
export const storeProblemMessage = "The saved connections could not be read.";

/** What `machines.json` holds. */
export interface StoreData {
  machines: MachineEntry[];
  /** The id the person chose last, or `local`. */
  chosen?: string;
}

export interface StoreRead {
  data: StoreData;
  /** Set when the file was bad and has been set aside. */
  problem: boolean;
}

/** Parses the file's text by hand. Returns undefined for anything the rules refuse. */
export function parseStore(text: string): StoreData | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { machines, "chosen-machine": chosen } = value as Record<string, unknown>;
  if (!Array.isArray(machines) || machines.length > maxEntries) return undefined;
  if (chosen !== undefined && typeof chosen !== "string") return undefined;
  const accepted: MachineEntry[] = [];
  for (const item of machines) {
    if (
      typeof item !== "object" ||
      item === null ||
      typeof (item as { id?: unknown }).id !== "string"
    ) {
      return undefined;
    }
    // Checked against none of the others for the limit, and against all of them for the name.
    const checked = checkEntry(item, accepted);
    if (!checked.ok || accepted.some((other) => other.id === checked.entry.id)) return undefined;
    accepted.push(checked.entry);
  }
  return chosen === undefined ? { machines: accepted } : { machines: accepted, chosen };
}

export function serializeStore(data: StoreData): string {
  const body: Record<string, unknown> = { machines: data.machines };
  if (data.chosen !== undefined) body["chosen-machine"] = data.chosen;
  return JSON.stringify(body) + "\n";
}

function readLimited(path: string): string | undefined {
  let descriptor: number;
  try {
    descriptor = openSync(path, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    if (fstatSync(descriptor).size > maxStoreBytes) throw new RangeError("too large");
    return readFileSync(descriptor, "utf8");
  } finally {
    closeSync(descriptor);
  }
}

/** The saved connections of one app storage folder. */
export class MachineStore {
  #folder: string;
  #now: () => number;
  #problem = false;

  constructor(folder: string, now: () => number = Date.now) {
    this.#folder = folder;
    this.#now = now;
  }

  get path(): string {
    return join(this.#folder, storeFileName);
  }

  /** True when the file read at start was set aside. */
  get problem(): boolean {
    return this.#problem;
  }

  /**
    Reads the file. A missing file is no entries. A file over the limit, not JSON or failing the
    rules is renamed to `machines.json.bad-<time>`, the older such file is deleted, and the
    result is empty with `problem` set.
  */
  read(): StoreRead {
    let data: StoreData | undefined;
    let bad = false;
    try {
      const text = readLimited(this.path);
      if (text === undefined) return { data: { machines: [] }, problem: false };
      data = parseStore(text);
      bad = data === undefined;
    } catch {
      bad = true;
    }
    if (!bad && data) return { data, problem: false };
    this.#problem = true;
    this.#setAside();
    return { data: { machines: [] }, problem: true };
  }

  /** Writes the file with mode 0600 to a temporary name, then renames it into place. */
  write(data: StoreData): void {
    const text = serializeStore(data);
    if (Buffer.byteLength(text) > maxStoreBytes) throw new RangeError("The store is too large");
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.tmp`;
    rmSync(temporary, { force: true });
    writeFileSync(temporary, text, { mode: 0o600, flag: "wx" });
    renameSync(temporary, this.path);
  }

  #setAside(): void {
    const stamp = new Date(this.#now()).toISOString().replace(/[:.]/g, "-");
    const aside = `${storeFileName}.bad-${stamp}`;
    try {
      renameSync(this.path, join(this.#folder, aside));
    } catch {
      return;
    }
    try {
      for (const name of readdirSync(this.#folder)) {
        if (name.startsWith(`${storeFileName}.bad-`) && name !== aside) {
          rmSync(join(this.#folder, name), { force: true });
        }
      }
    } catch {
      // The old file stays: only the newest is promised, and nothing depends on the others.
    }
  }
}
