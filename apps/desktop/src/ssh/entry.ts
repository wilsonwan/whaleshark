import {
  isMachineIcon,
  listedComputerSchema,
  listedUserSchema,
  maxComputerAddresses,
  pinnedKeysSchema,
  portSchema,
  serverIdSchema,
  type HostKey,
  type ListedComputer,
  type MachineIcon,
} from "@whaleshark/protocol";
import { windowsIdentityMessage } from "../../../../packages/ssh-identity/windows";
import { randomBytes } from "node:crypto";
import { linux, type Platform } from "../platform";
import { isIP, isIPv6 } from "node:net";
import { sameWay, type LearnedWay } from "../../../../packages/ways/src/ways";

const expectedSchema = listedComputerSchema.pick({ name: true, hostKeys: true });
export type ExpectedComputer = Pick<ListedComputer, "name" | "hostKeys">;

export interface MachineEntry {
  id: string;
  name: string;
  host: string;
  user?: string;
  port?: number;
  identityFile?: string;
  connectAtStart: boolean;
  /** The last icon its server gave. */
  icon?: MachineIcon;
  /** The id its server told, unless another connection holds that id for another server. */
  serverId?: string;
  /** The only host keys accepted there. Absent for a connection that known_hosts is for. */
  hostKeys?: HostKey[];
  /** Signs in with the app's own key, and without the person's SSH configuration. */
  ownKey?: true;
  /**
   * What the list says about a computer the person signs in to by hand. Until it answered once, a
   * computer that shows another key is refused.
   */
  expected?: ExpectedComputer;
  /** The person is still adding it: no server was found there and no install there has ended. */
  adding?: true;
  /** Where its server said that the computer answers too. */
  ways?: LearnedWay[];
  /** The one of `ways` that worked last. Absent when `host` did. */
  lastWay?: LearnedWay;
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
  hostEmpty: "Enter a host.",
  hostDash: "A host cannot start with -.",
  host: "Use a host name, an address, an alias from your SSH configuration, or an IPv6 address in [ ].",
  user: "Use at most 32 letters, digits, dots, underscores and dashes, not starting with a dash.",
  port: "Use a port from 1 to 65535.",
  identityFile: "Use an absolute path or one starting with ~/, at most 1,024 bytes.",
  windowsIdentity: windowsIdentityMessage,
  tooMany: "At most 32 connections can be saved.",
  notAnEntry: "The connection is not valid.",
} as const;

/** A host or a server's name, cut to the length a connection's name can have. */
export function connectionName(text: string): string {
  return Array.from(text).slice(0, maxNameCharacters).join("").trimEnd();
}

export const isServerId = (value: unknown): value is string =>
  serverIdSchema.safeParse(value).success;

export function newMachineId(): string {
  return randomBytes(6).toString("hex");
}

function isHost(host: string): boolean {
  if (Buffer.byteLength(host) > maxHostBytes) return false;
  if (host.startsWith("[")) return host.endsWith("]") && isIPv6(host.slice(1, -1));
  return hostPattern.test(host);
}

function readWay(value: unknown): LearnedWay | undefined {
  const { address, port } = Object(value) as Record<string, unknown>;
  const checked = portSchema.safeParse(port);
  if (typeof address !== "string" || !isIP(address) || !checked.success) return undefined;
  return { address, port: checked.data };
}

const readWays = (value: unknown) =>
  Array.isArray(value)
    ? value.slice(0, maxComputerAddresses).flatMap((one) => readWay(one) ?? [])
    : [];

function unset(value: unknown): boolean {
  return value === undefined || value === "";
}

/** `otherEntries` are the saved entries besides the one being edited. */
export function checkEntry(
  input: unknown,
  otherEntries: readonly MachineEntry[],
  makeId: () => string = newMachineId,
  platform: Platform = linux,
): EntryCheck {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, message: messages.notAnEntry };
  }
  const given = input as Record<string, unknown>;
  if (otherEntries.length >= maxEntries) return { ok: false, message: messages.tooMany };

  const {
    name,
    host,
    user,
    port,
    identityFile,
    connectAtStart,
    id,
    icon,
    serverId,
    hostKeys,
    ownKey,
    expected,
    adding,
    ways,
    lastWay,
  } = given;
  if (typeof host !== "string" || host === "") {
    return { ok: false, field: "host", message: messages.hostEmpty };
  }
  if (host.startsWith("-")) return { ok: false, field: "host", message: messages.hostDash };
  if (!isHost(host)) return { ok: false, field: "host", message: messages.host };

  if (typeof name !== "string" || name === "") {
    return { ok: false, field: "name", message: messages.nameEmpty };
  }
  if (Array.from(name).length > maxNameCharacters) {
    return { ok: false, field: "name", message: messages.nameLong };
  }
  if (controlCharacter.test(name)) {
    return { ok: false, field: "name", message: messages.nameControl };
  }

  if (!unset(user) && !(hostKeys !== undefined && listedUserSchema.safeParse(user).success)) {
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
      !platform.isIdentityPath(identityFile)
    ) {
      return {
        ok: false,
        field: "identityFile",
        message: platform.sshMultiplexing ? messages.identityFile : messages.windowsIdentity,
      };
    }
  }
  if (typeof connectAtStart !== "boolean") return { ok: false, message: messages.notAnEntry };
  if (id !== undefined && (typeof id !== "string" || !idPattern.test(id))) {
    return { ok: false, message: messages.notAnEntry };
  }

  const pins = hostKeys === undefined ? undefined : pinnedKeysSchema.safeParse(hostKeys);
  if (pins?.success === false || (ownKey !== undefined && ownKey !== true) || (ownKey && !pins)) {
    return { ok: false, message: messages.notAnEntry };
  }

  const listed = expected === undefined ? undefined : expectedSchema.safeParse(expected);
  if (listed?.success === false) return { ok: false, message: messages.notAnEntry };

  const entry: MachineEntry = {
    id: id === undefined ? makeId() : (id as string),
    name,
    host,
    connectAtStart,
  };
  if (!unset(user)) entry.user = user as string;
  if (port !== undefined) entry.port = port as number;
  if (!unset(identityFile)) entry.identityFile = identityFile as string;
  if (isMachineIcon(icon)) entry.icon = icon;
  if (isServerId(serverId)) entry.serverId = serverId;
  if (pins) entry.hostKeys = pins.data;
  if (ownKey) entry.ownKey = true;
  if (listed) entry.expected = listed.data;
  if (adding === true) entry.adding = true;
  const learned = readWays(ways);
  if (learned.length) entry.ways = learned;
  const last = learned.find((way) => sameWay(way, readWay(lastWay)));
  if (last) entry.lastWay = last;
  return { ok: true, entry };
}

/** An address as a connection has it, with an IPv6 address in brackets. */
export const entryHost = (address: string) => (isIPv6(address) ? `[${address}]` : address);

/** `ssh` cannot resolve an IPv6 address in brackets. */
export function sshHost(host: string): string {
  return host.startsWith("[") ? host.slice(1, -1) : host;
}

export function endpointOf(entry: Pick<MachineEntry, "host" | "user" | "port">): string {
  return `ssh://${entry.user ? `${entry.user}@` : ""}${entry.host}${entry.port === undefined ? "" : `:${entry.port}`}`;
}

export function sameRoute(a: MachineEntry, b: MachineEntry): boolean {
  return (
    a.host === b.host && a.user === b.user && a.port === b.port && a.identityFile === b.identityFile
  );
}
