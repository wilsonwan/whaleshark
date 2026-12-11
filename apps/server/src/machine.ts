import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { maxMachineNameLength, type MachineEntity } from "@whaleshark/protocol";
import type { Directory } from "./directory.ts";
import { quote } from "./log.ts";

/** Where the machine's host name comes from, and how often the server reads it. */
export interface HostNameSetup {
  /** Reads the host name as the operating system gives it. It is given the server's data folder. */
  read(dataDir: string): string;
  /** How long the server waits between two reads, in milliseconds. */
  checkIntervalMs: number;
}

/** The production source: the operating system's host name, read every 30 seconds. */
export const systemHostName: HostNameSetup = {
  read: () => hostname(),
  checkIntervalMs: 30_000,
};

/** The name a machine shows for a host name. */
export const unknownMachineName = "unknown";

/**
 * The machine's name for a host name: trimmed of white space, `unknown` when nothing is left, and
 * cut to 255 characters, counted as code points. A name cut in the middle is trimmed again, so
 * that it never ends in white space. It is never empty, because it starts with the first
 * character of the trimmed name.
 */
export function machineName(hostName: string): string {
  const trimmed = hostName.trim();
  if (trimmed === "") return unknownMachineName;
  const characters = Array.from(trimmed);
  if (characters.length <= maxMachineNameLength) return trimmed;
  return characters.slice(0, maxMachineNameLength).join("").trimEnd();
}

export interface MachineOptions {
  directory: Directory;
  /** Reads the host name. A read that throws gives no name. */
  readHostName: () => string;
  log: (line: string) => void;
  /** The machine's id. A random one, made at start, unless a test gives its own. */
  id?: string;
}

/**
 * The machine entity: the machine the server runs on, with its host name. There is exactly one,
 * and it is never removed. It is put in the directory at start, and again each time a check finds
 * that the name changed.
 */
export class Machine {
  readonly id: string;
  #options: MachineOptions;
  #name: string | undefined;
  #archivedSessions: number | undefined;

  constructor(options: MachineOptions) {
    this.#options = options;
    this.id = options.id ?? randomUUID();
  }

  /** The name the directory holds, once started. */
  get name(): string | undefined {
    return this.#name;
  }

  /**
   * Puts the machine in the directory, with the number of archived sessions when one is given. A
   * host name that cannot be read gives `unknown`.
   */
  start(archivedSessions?: number): MachineEntity {
    this.#name = machineName(this.#read() ?? "");
    this.#archivedSessions = archivedSessions;
    return this.#put(this.#name);
  }

  /**
   * Reads the host name again, and changes the machine when its name changed. A read that fails
   * changes nothing. Returns whether the machine changed.
   */
  check(): boolean {
    if (this.#name === undefined) throw new Error("Start the machine before checking it");
    const read = this.#read();
    if (read === undefined) return false;
    const name = machineName(read);
    if (name === this.#name) return false;
    this.#options.log(
      `The machine's name changed from ${quote(this.#name, maxMachineNameLength)} to ${quote(name, maxMachineNameLength)}`,
    );
    this.#name = name;
    this.#put(name);
    return true;
  }

  /** Checks the name every `intervalMs` until the returned function is called. */
  watch(intervalMs: number): () => void {
    const timer = setInterval(() => this.check(), intervalMs);
    return () => clearInterval(timer);
  }

  setArchivedSessions(count: number): void {
    if (this.#name === undefined) throw new Error("Start the machine before counting its sessions");
    this.#archivedSessions = count;
    this.#put(this.#name);
  }

  #read(): string | undefined {
    try {
      return this.#options.readHostName();
    } catch {
      return undefined;
    }
  }

  #put(name: string): MachineEntity {
    return this.#options.directory.put({
      kind: "machine",
      id: this.id,
      data:
        this.#archivedSessions === undefined
          ? { name }
          : { name, archivedSessions: this.#archivedSessions },
    }) as MachineEntity;
  }
}
