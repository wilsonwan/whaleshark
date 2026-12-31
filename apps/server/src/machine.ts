import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { hostname } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import {
  maxMachineNameLength,
  type AwakeProblem,
  type MachineEntity,
  type MachineIcon,
} from "@whaleshark/protocol";
import type { Directory } from "./directory.ts";
import { quote } from "./log.ts";
import { detectMachineIcon } from "./machine-icon.ts";

export interface HostNameSetup {
  /** Reads the name people know the machine by. It is given the server's data folder. */
  read(dataDir: string, platform?: NodeJS.Platform): string;
  /** How long the server waits between two reads, in milliseconds. */
  checkIntervalMs: number;
  /** Finds what kind of computer the machine is. It is given the server's data folder. */
  detectIcon?(dataDir: string, platform?: NodeJS.Platform): MachineIcon | undefined;
}

export interface NameSources {
  platform: NodeJS.Platform;
  hostName: () => string;
  /** The computer name set in macOS. */
  computerName: () => string;
  /** The text of `/etc/machine-info`, where systemd keeps the pretty host name. */
  machineInfo: () => string;
}

const systemSources: NameSources = {
  platform: process.platform,
  hostName: hostname,
  computerName: () =>
    execFileSync("/usr/sbin/scutil", ["--get", "ComputerName"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2_000,
    }),
  machineInfo: () => readFileSync("/etc/machine-info", "utf8"),
};

function attempt(read: () => string): string {
  try {
    return read().trim();
  } catch {
    return "";
  }
}

function prettyHostName(machineInfo: string): string {
  const value = /^[ \t]*PRETTY_HOSTNAME=(.*)$/m.exec(machineInfo)?.[1]?.trim() ?? "";
  const quoted = /^(["'])(.*)\1$/.exec(value);
  if (!quoted) return value.replace(/\\(.)/g, "$1");
  return quoted[1] === '"' ? quoted[2]!.replace(/\\(["\\$`])/g, "$1") : quoted[2]!;
}

/**
 * The name the person gave the machine, which is the computer name on macOS and the pretty host
 * name on Linux. Without one, the host name up to its domain.
 */
export function readMachineName(sources: NameSources = systemSources): string {
  const { platform, hostName, computerName, machineInfo } = sources;
  const given =
    platform === "darwin"
      ? attempt(computerName)
      : platform === "linux"
        ? prettyHostName(attempt(machineInfo)).trim()
        : "";
  if (given) return given;
  const full = hostName().trim();
  return isIP(full) ? full : full.split(".", 1)[0] || full;
}

/** The production source: the operating system's name for the machine, read every 30 seconds. */
export const systemHostName: HostNameSetup = {
  read: (_dataDir, platform = process.platform) => readMachineName({ ...systemSources, platform }),
  checkIntervalMs: 30_000,
  detectIcon: (_dataDir, platform = process.platform) =>
    platform === "win32" ? undefined : detectMachineIcon(),
};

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

/** The id the server keeps for life. A migration made it. */
export function readServerId(db: DatabaseSync): string {
  return db.prepare("SELECT id FROM server").get()!.id as string;
}

export interface MachineOptions {
  directory: Directory;
  /** Reads the host name. A read that throws gives no name. */
  readHostName: () => string;
  /** Called once, at start. One that throws finds nothing. */
  detectIcon?: () => MachineIcon | undefined;
  log: (line: string) => void;
  /** The id of the machine's entity. A random one, made at start, unless a test gives its own. */
  id?: string;
}

/**
 * There is exactly one, and it is never removed. It is put in the directory at start, and again
 * each time a check finds that the name changed.
 */
export class Machine {
  readonly id: string;
  #options: MachineOptions;
  #hostName: string | undefined;
  #displayName = "";
  #icon: MachineIcon | "" = "";
  #detectedIcon: MachineIcon | undefined;
  #archivedSessions: number | undefined;
  #awakeProblem: AwakeProblem | undefined;
  #serverId: string | undefined;
  #follower: (() => void) | undefined;

  constructor(options: MachineOptions) {
    this.#options = options;
    this.id = options.id ?? randomUUID();
  }

  /** The name the directory holds, once started. */
  get name(): string | undefined {
    return this.#displayName || this.#hostName;
  }

  /** The name and icon that people see. */
  get shown(): { name: string; icon: MachineIcon | undefined } {
    return {
      name: this.name ?? unknownMachineName,
      icon: this.#icon || this.#detectedIcon,
    };
  }

  /** Calls `changed` after anything about the machine changed. */
  follow(changed: () => void): void {
    this.#follower = changed;
  }

  /**
   * Puts the machine in the directory, with the number of archived sessions and the server's id when
   * they are given. A host name that cannot be read gives `unknown`.
   */
  start(archivedSessions?: number, serverId?: string): MachineEntity {
    this.#serverId = serverId;
    this.#hostName = machineName(this.#read() ?? "");
    this.#detectedIcon = this.#detect();
    this.#archivedSessions = archivedSessions;
    return this.#put(this.#hostName);
  }

  /**
   * How the machine shows to people. An absent part stays as it is, an empty name restores the host
   * name, and an empty icon the detected one.
   */
  setDisplay({
    name = this.#displayName,
    icon = this.#icon,
  }: {
    name?: string;
    icon?: MachineIcon | "";
  }): void {
    if (this.#hostName === undefined) throw new Error("Start the machine before naming it");
    if (name === this.#displayName && icon === this.#icon) return;
    this.#displayName = name;
    this.#icon = icon;
    this.#put(this.#hostName);
  }

  /**
   * Reads the host name again, and changes the machine when it changed. A display name stays. A
   * read that fails changes nothing. Returns whether the machine changed.
   */
  check(): boolean {
    if (this.#hostName === undefined) throw new Error("Start the machine before checking it");
    const read = this.#read();
    if (read === undefined) return false;
    const name = machineName(read);
    if (name === this.#hostName) return false;
    this.#options.log(
      `The machine's host name changed from ${quote(this.#hostName, maxMachineNameLength)} to ${quote(name, maxMachineNameLength)}`,
    );
    this.#hostName = name;
    this.#put(name);
    return true;
  }

  /** Checks the name every `intervalMs` until the returned function is called. */
  watch(intervalMs: number): () => void {
    const timer = setInterval(() => this.check(), intervalMs);
    return () => clearInterval(timer);
  }

  setArchivedSessions(count: number, deletedSession?: string): void {
    if (this.#hostName === undefined)
      throw new Error("Start the machine before counting its sessions");
    this.#archivedSessions = count;
    this.#put(this.#hostName, deletedSession);
  }

  setAwakeProblem(problem: AwakeProblem | undefined): void {
    if (this.#hostName === undefined)
      throw new Error("Start the machine before saying what it cannot do");
    if (problem === this.#awakeProblem) return;
    this.#awakeProblem = problem;
    this.#put(this.#hostName);
  }

  #read(): string | undefined {
    try {
      return this.#options.readHostName();
    } catch {
      return undefined;
    }
  }

  #detect(): MachineIcon | undefined {
    try {
      return this.#options.detectIcon?.();
    } catch {
      return undefined;
    }
  }

  #put(hostName: string, deletedSession?: string): MachineEntity {
    const entity = this.#options.directory.put({
      kind: "machine",
      id: this.id,
      data: {
        name: this.#displayName || hostName,
        hostName,
        icon: this.#icon,
        ...(this.#detectedIcon && { detectedIcon: this.#detectedIcon }),
        ...(deletedSession && { deletedSession }),
        ...(this.#archivedSessions !== undefined && { archivedSessions: this.#archivedSessions }),
        ...(this.#awakeProblem && { awakeProblem: this.#awakeProblem }),
        ...(this.#serverId && { serverId: this.#serverId }),
      },
    }) as MachineEntity;
    this.#follower?.();
    return entity;
  }
}
