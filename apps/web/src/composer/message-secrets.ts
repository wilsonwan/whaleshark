import {
  envNameSchema,
  matchKey,
  maskKey,
  secretValueSchema,
  messageSecretsFeature,
} from "@whaleshark/protocol";
import { hasFeature, ready, type ConnectionStatus } from "../sessions";

export interface SecretValue {
  name: string;
  value: string;
}
export interface ReviewKey extends SecretValue {
  original?: string;
  mask?: string;
  folder: boolean;
  replace?: boolean;
  saved?: boolean;
  literal?: boolean;
}
export const reference = (name: string, folder = false) => "🔒" + (folder ? "$" : "") + name;
export function needsLockSpace(text: string, end: number, next: string) {
  return (
    /^[A-Za-z0-9_]/u.test(next) &&
    !/[A-Za-z0-9_]/u.test(text.charAt(end)) &&
    /🔒\$?[A-Za-z_][A-Za-z0-9_]*$/u.test(text.slice(0, end))
  );
}
export function valueProblem(value: string) {
  if (/[\r\n]/u.test(value)) return "Enter one line only.";
  if (!secretValueSchema.safeParse(value).success)
    return "Use at least four characters and at most 8,192 UTF-8 bytes, without null characters.";
  return null;
}
export function readKeys(text: string, folder: boolean) {
  const rows: (string | ReviewKey)[] = text.split(/\r\n?|\n/u).map((original) => {
    const line = original.trim();
    const equals = line.indexOf("=");
    const supplied = equals < 0 ? "" : line.slice(0, equals).trim();
    if (/\s/u.test(supplied)) return original;
    const match = matchKey(line.slice(equals + 1));
    if (!match) return original;
    return {
      original,
      mask: maskKey(match),
      folder,
      value: match.key,
      name: envNameSchema.safeParse(supplied).success ? supplied : match.shape.name,
    };
  });
  const keys = rows.filter((row) => typeof row !== "string");
  return keys.length
    ? {
        rows:
          keys.length === 1 && text.trim() === keys[0]!.value
            ? [{ ...keys[0]!, original: text }]
            : rows,
      }
    : null;
}

export function temporaryLocks(text: string) {
  const starts = new Map<string, number>();
  for (const match of text.matchAll(/🔒([A-Za-z_][A-Za-z0-9_]*)/gu)) {
    const name = match[1]!;
    if (!starts.has(name)) starts.set(name, match.index);
  }
  return starts;
}

export class MessageSecrets {
  values: SecretValue[] = [];
  reviewing = false;
  sending = false;
  retry?: { key: string; text: string };
  get busy() {
    return this.reviewing || this.sending;
  }
  textProblem(text: string, body: string) {
    if (!this.values.length && !text.includes("🔒")) return;
    const names = temporaryLocks(text);
    if (this.values.length !== names.size || this.values.some(({ name }) => !names.has(name)))
      return "Add the secret value again or remove its lock before sending.";
    if (this.values.some(({ value, name }) => body.includes(value) || name.includes(value)))
      return "Remove the secret value from the message or change the secret before sending.";
  }
  problem(connection: ConnectionStatus, unavailable: boolean) {
    if (this.busy) return this.sending ? "Sending secrets…" : "Review the secrets before sending.";
    if (
      this.values.length &&
      (unavailable || !ready(connection) || !hasFeature(connection, messageSecretsFeature))
    )
      return "Temporary secrets need an idle connected session on an updated server.";
    return undefined;
  }
  follow(text: string) {
    if (!this.values.length) return;
    const names = temporaryLocks(text);
    const kept = this.values.filter(({ name }) => names.has(name));
    if (kept.length !== this.values.length) {
      this.values = kept;
      this.retry = undefined;
    }
  }
}
