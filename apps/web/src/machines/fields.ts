import {
  windowsIdentityPath,
  windowsIdentityMessage,
} from "../../../../packages/ssh-identity/windows";
import type { EntryField, MachineEntryInput } from "./interface";

// The desktop app's `checkEntry` has the same rules and messages.

export const maxEntries = 32;
export const maxNameCharacters = 64;
export const maxHostBytes = 253;
export const maxUserBytes = 32;
export const maxIdentityFileBytes = 1024;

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
  windowsIdentity: windowsIdentityMessage,
  tooMany: "At most 32 connections can be saved.",
} as const;

export interface EntryDraft {
  name: string;
  host: string;
  user: string;
  port: string;
  identityFile: string;
  connectAtStart: boolean;
}

export type FieldErrors = Partial<Record<EntryField, string>>;

const controlCharacter = /\p{Cc}/u;
const hostPattern = /^[A-Za-z0-9._:%-]+$/;
const userPattern = /^[A-Za-z0-9._-]+$/;
/** What Node's `isIPv6`, which the desktop app uses, takes after the `%`. */
const zonePattern = /^[-.:0-9A-Za-z]+$/;
const byteLength = (text: string) => new TextEncoder().encode(text).length;

function isIPv4(text: string): boolean {
  const parts = text.split(".");
  return (
    parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && +part <= 255)
  );
}

function groupCount(run: string, last: boolean): number | undefined {
  if (run === "") return 0;
  const groups = run.split(":");
  let count = 0;
  for (const [index, group] of groups.entries()) {
    if (last && index === groups.length - 1 && group.includes(".")) {
      if (!isIPv4(group)) return undefined;
      count += 2;
    } else if (/^[0-9A-Fa-f]{1,4}$/.test(group)) {
      count += 1;
    } else {
      return undefined;
    }
  }
  return count;
}

function isIPv6(text: string): boolean {
  const [address = "", zone] = text.split(/%(.*)/s);
  if (zone !== undefined && !zonePattern.test(zone)) return false;
  const halves = address.split("::");
  if (halves.length === 1) return groupCount(address, true) === 8;
  if (halves.length > 2) return false;
  const before = groupCount(halves[0]!, false);
  const after = groupCount(halves[1]!, true);
  return before !== undefined && after !== undefined && before + after <= 7;
}

interface Others {
  lowerCaseNames: ReadonlySet<string>;
  sshMultiplexing: boolean;
}

const rules: Record<EntryField, (value: string, others: Others) => string | undefined> = {
  name: (value, { lowerCaseNames }) => {
    if (value === "") return messages.nameEmpty;
    if (Array.from(value).length > maxNameCharacters) return messages.nameLong;
    if (controlCharacter.test(value)) return messages.nameControl;
    return lowerCaseNames.has(value.toLowerCase()) ? messages.nameTaken : undefined;
  },
  host: (value) => {
    if (value === "") return messages.hostEmpty;
    if (value.startsWith("-")) return messages.hostDash;
    const fits = byteLength(value) <= maxHostBytes;
    const bracketed = value.startsWith("[") && value.endsWith("]") && isIPv6(value.slice(1, -1));
    return fits && (bracketed || hostPattern.test(value)) ? undefined : messages.host;
  },
  user: (value) =>
    value === "" ||
    (byteLength(value) <= maxUserBytes && !value.startsWith("-") && userPattern.test(value))
      ? undefined
      : messages.user,
  port: (value) =>
    value === "" || (/^[0-9]+$/.test(value) && +value >= 1 && +value <= 65535)
      ? undefined
      : messages.port,
  identityFile: (value, { sshMultiplexing }) =>
    value === "" ||
    ((sshMultiplexing
      ? value.startsWith("/") || value.startsWith("~/")
      : windowsIdentityPath(value)) &&
      byteLength(value) <= maxIdentityFileBytes &&
      !controlCharacter.test(value))
      ? undefined
      : sshMultiplexing
        ? messages.identityFile
        : messages.windowsIdentity,
};

export const fieldOrder: readonly EntryField[] = ["name", "host", "user", "port", "identityFile"];

export interface DraftCheck {
  errors: FieldErrors;
  formError?: string;
  entry?: MachineEntryInput;
}

export function checkDraft(
  draft: EntryDraft,
  otherNames: readonly string[],
  id?: string,
  sshMultiplexing = true,
): DraftCheck {
  const host = draft.host.trim();
  const trimmed = {
    name: draft.name.trim() || host,
    host,
    user: draft.user.trim(),
    port: draft.port.trim(),
    identityFile: sshMultiplexing ? draft.identityFile.trim() : draft.identityFile,
  };
  const context: Others = {
    sshMultiplexing,
    lowerCaseNames: new Set(otherNames.map((name) => name.toLowerCase())),
  };
  const errors: FieldErrors = {};
  for (const field of fieldOrder) {
    const message = rules[field](trimmed[field], context);
    if (message) errors[field] = message;
  }
  const tooMany = otherNames.length >= maxEntries;
  if (tooMany || Object.keys(errors).length > 0) {
    return { errors, ...(tooMany ? { formError: messages.tooMany } : {}) };
  }
  const entry: MachineEntryInput = {
    ...(id === undefined ? {} : { id }),
    name: trimmed.name,
    host: trimmed.host,
    ...(trimmed.user === "" ? {} : { user: trimmed.user }),
    ...(trimmed.port === "" ? {} : { port: Number(trimmed.port) }),
    ...(trimmed.identityFile === "" ? {} : { identityFile: trimmed.identityFile }),
    connectAtStart: draft.connectAtStart,
  };
  return { errors, entry };
}
