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
import { linux, type Platform } from "../platform";
import { join } from "node:path";
import { checkEntry, isServerId, maxEntries, type MachineEntry } from "./entry";

export const storeFileName = "machines.json";
export const maxStoreBytes = 512 * 1024;
const maxLetIn = 256;
export const storeProblemMessage = "The saved connections could not be read.";

export interface StoreData {
  machines: MachineEntry[];
  chosen?: string;
  /** The id the server of this computer told. */
  localServerId?: string;
  /** The ids of the servers that let the app's own key in. */
  letIn?: string[];
}

export interface StoreRead {
  data: StoreData;
  problem: boolean;
}

export function parseStore(text: string, platform: Platform = linux): StoreData | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const {
    machines,
    "chosen-machine": chosen,
    "local-server": localServerId,
    "let-in": letIn,
  } = value as Record<string, unknown>;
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
    const checked = checkEntry(item, accepted, undefined, platform);
    if (!checked.ok || accepted.some((other) => other.id === checked.entry.id)) return undefined;
    accepted.push(checked.entry);
  }
  return {
    machines: accepted,
    ...(chosen !== undefined && { chosen }),
    ...(isServerId(localServerId) && { localServerId }),
    ...(Array.isArray(letIn) && { letIn: letIn.filter(isServerId).slice(-maxLetIn) }),
  };
}

export function serializeStore(data: StoreData): string {
  const body: Record<string, unknown> = { machines: data.machines };
  if (data.chosen !== undefined) body["chosen-machine"] = data.chosen;
  if (data.localServerId !== undefined) body["local-server"] = data.localServerId;
  if (data.letIn?.length) body["let-in"] = data.letIn.slice(-maxLetIn);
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

export class MachineStore {
  readonly platform: Platform;
  #folder: string;
  #now: () => number;

  constructor(folder: string, now: () => number = Date.now, platform: Platform = linux) {
    this.platform = platform;
    this.#folder = folder;
    this.#now = now;
  }

  get path(): string {
    return join(this.#folder, storeFileName);
  }

  /** Moves a file it cannot accept to `machines.json.bad-<time>`, and deletes any older one. */
  read(): StoreRead {
    let data: StoreData | undefined;
    let bad = false;
    try {
      const text = readLimited(this.path);
      if (text === undefined) return { data: { machines: [] }, problem: false };
      data = parseStore(text, this.platform);
      bad = data === undefined;
    } catch {
      bad = true;
    }
    if (!bad && data) return { data, problem: false };
    this.#setAside();
    return { data: { machines: [] }, problem: true };
  }

  write(data: StoreData): void {
    const text = serializeStore(data);
    if (Buffer.byteLength(text) > maxStoreBytes) throw new RangeError("The store is too large");
    mkdirSync(this.#folder, {
      recursive: true,
      mode: this.platform.directoryMode,
    });
    const temporary = `${this.path}.tmp`;
    rmSync(temporary, { force: true });
    writeFileSync(temporary, text, {
      mode: this.platform.fileMode,
      flag: "wx",
    });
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
      return;
    }
  }
}
