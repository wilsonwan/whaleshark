import { randomBytes } from "node:crypto";
import { isAbsolute } from "node:path";
import { isIPv6 } from "node:net";

/** A saved connection to a machine reached over SSH. */
export interface MachineEntry {
  /** 12 lowercase hex characters, made by the app. */
  id: string;
  name: string;
  host: string;
  user?: string;
  port?: number;
  identityFile?: string;
  connectAtStart: boolean;
}

export const maxEntries = 32;
export const maxNameCharacters = 64;
export const maxHostBytes = 253;
export const maxUserBytes = 32;
export const maxIdentityFileBytes = 1024;

export type EntryField = "name" | "host" | "user" | "port" | "identityFile";

export type EntryCheck =
  | { ok: true; entry: MachineEntry }
  | { ok: false; field?: EntryField; message: string };

const idPattern = /^[0-9a-f]{12}$/;
const hostPattern = /^[A-Za-z0-9._:%-]+$/;
const userPattern = /^[A-Za-z0-9._-]+$/;
const controlCharacter = /\p{Cc}/u;

export const messages = {
  nameEmpty: "Enter a name.",
  nameLong: "Use at most 64 characters.",
  nameControl: "Use no control characters.",
  nameTaken: "Another connection has this name.",
  hostEmpty: "Enter a host.",
  hostDash: "A host cannot start with -.",
  host: "Use a host name, an address, an alias from your SSH configuration, or an IPv6 address in [ ].",
  user: "Use at most 32 letters, digits, dots, underscores and dashes, not starting with a dash.",
  port: "Use a port from 1 to 65535.",
  identityFile: "Use an absolute path or one starting with ~/, at most 1,024 bytes.",
  tooMany: "At most 32 connections can be saved.",
  notAnEntry: "The connection is not valid.",
} as const;

export function newMachineId(): string {
  return randomBytes(6).toString("hex");
}

function isHost(host: string): boolean {
  if (Buffer.byteLength(host) > maxHostBytes) return false;
  if (host.startsWith("[")) return host.endsWith("]") && isIPv6(host.slice(1, -1));
  return hostPattern.test(host);
}

function unset(value: unknown): boolean {
  return value === undefined || value === "";
}

/**
  Checks an entry as the page or the store gives it, and returns it with only the fields it
  knows. `otherEntries` are the saved entries besides the one being edited. A missing `id` is made
  here. The result is the same for the same input, so the runner checks the entry again before
  every spawn.
*/
export function checkEntry(
  input: unknown,
  otherEntries: readonly MachineEntry[],
  makeId: () => string = newMachineId,
): EntryCheck {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, message: messages.notAnEntry };
  }
  const given = input as Record<string, unknown>;
  if (otherEntries.length >= maxEntries) return { ok: false, message: messages.tooMany };

  const { name, host, user, port, identityFile, connectAtStart, id } = given;
  if (typeof name !== "string" || name === "") {
    return { ok: false, field: "name", message: messages.nameEmpty };
  }
  if (Array.from(name).length > maxNameCharacters) {
    return { ok: false, field: "name", message: messages.nameLong };
  }
  if (controlCharacter.test(name)) {
    return { ok: false, field: "name", message: messages.nameControl };
  }
  const lowered = name.toLowerCase();
  if (otherEntries.some((other) => other.name.toLowerCase() === lowered)) {
    return { ok: false, field: "name", message: messages.nameTaken };
  }

  if (typeof host !== "string" || host === "") {
    return { ok: false, field: "host", message: messages.hostEmpty };
  }
  if (host.startsWith("-")) return { ok: false, field: "host", message: messages.hostDash };
  if (!isHost(host)) return { ok: false, field: "host", message: messages.host };

  if (!unset(user)) {
    if (
      typeof user !== "string" ||
      Buffer.byteLength(user) > maxUserBytes ||
      user.startsWith("-") ||
      !userPattern.test(user)
    ) {
      return { ok: false, field: "user", message: messages.user };
    }
  }
  if (
    port !== undefined &&
    (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535)
  ) {
    return { ok: false, field: "port", message: messages.port };
  }
  if (!unset(identityFile)) {
    if (
      typeof identityFile !== "string" ||
      Buffer.byteLength(identityFile) > maxIdentityFileBytes ||
      controlCharacter.test(identityFile) ||
      !(isAbsolute(identityFile) || identityFile.startsWith("~/"))
    ) {
      return { ok: false, field: "identityFile", message: messages.identityFile };
    }
  }
  if (typeof connectAtStart !== "boolean") return { ok: false, message: messages.notAnEntry };
  if (id !== undefined && (typeof id !== "string" || !idPattern.test(id))) {
    return { ok: false, message: messages.notAnEntry };
  }

  const entry: MachineEntry = {
    id: id === undefined ? makeId() : (id as string),
    name,
    host,
    connectAtStart,
  };
  if (!unset(user)) entry.user = user as string;
  if (port !== undefined) entry.port = port as number;
  if (!unset(identityFile)) entry.identityFile = identityFile as string;
  return { ok: true, entry };
}

/** The host as `ssh` takes it: an IPv6 address without the brackets, which `ssh` cannot resolve. */
export function sshHost(host: string): string {
  return host.startsWith("[") ? host.slice(1, -1) : host;
}

/** The address for people: `ssh://[user@]host[:port]`, as entered. */
export function endpointOf(entry: Pick<MachineEntry, "host" | "user" | "port">): string {
  return `ssh://${entry.user ? `${entry.user}@` : ""}${entry.host}${entry.port === undefined ? "" : `:${entry.port}`}`;
}

/** Whether the two entries reach the machine the same way. */
export function sameRoute(a: MachineEntry, b: MachineEntry): boolean {
  return (
    a.host === b.host && a.user === b.user && a.port === b.port && a.identityFile === b.identityFile
  );
}
