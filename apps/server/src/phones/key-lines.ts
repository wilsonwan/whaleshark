import { createHash } from "node:crypto";

const keyType = "ssh-ed25519";
export const publicKeyBytes = 32;

export interface OwnLine {
  kind: "pair" | "phone" | "hub" | "link";
  id: string;
  /** The key as `authorized_keys` holds it. */
  key: string;
  /** What the key of another computer runs here. */
  command?: string;
}

const key = "(AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43})";
const pairLine = new RegExp(
  `^restrict,expiry-time="\\d{14}Z?",command="([^"]*)" ${keyType} ${key} whaleshark-pair-([0-9a-f]{12})-([0-9a-f]{32})$`,
);
const computerLine = new RegExp(
  `^restrict,command="([^"]*)" ${keyType} ${key} whaleshark-(hub|link)-([0-9a-f]{12})-([0-9a-f]{32})$`,
);
const phoneLine = new RegExp(`^restrict,.* ${keyType} ${key} whaleshark-phone-([0-9a-f]{32})$`);

/**
 * Names the phone to `attach`, and runs what the phone asked for as SSH would without it. An open
 * connection can still start commands after its key is gone, so each command looks for the line.
 * Lines with this text are in people's files, so `parseOwnLine` must keep reading it when it
 * changes.
 */
const phoneCommand = (id: string) =>
  `sh -c 'WHALESHARK_PHONE=${id}; export WHALESHARK_PHONE; ` +
  `grep -qs \\"^restrict,.* whaleshark-phone-$WHALESHARK_PHONE$\\" \\"$HOME/.ssh/authorized_keys\\" || ` +
  `{ echo \\"This phone is no longer let in.\\" >&2; exit 77; }; ` +
  `exec \\"$SHELL\\" -c \\"$SSH_ORIGINAL_COMMAND\\"'`;

/** Tells the one-time keys of two servers of one user apart. */
export function instanceOf(dataDir: string): string {
  return createHash("sha256").update(dataDir).digest("hex").slice(0, 12);
}

export function encodedKey(publicKey: Uint8Array): string {
  if (publicKey.length !== publicKeyBytes)
    throw new RangeError(`An Ed25519 public key is ${publicKeyBytes} bytes`);
  const head = Buffer.alloc(8 + keyType.length);
  head.writeUInt32BE(keyType.length);
  head.write(keyType, 4);
  head.writeUInt32BE(publicKeyBytes, 4 + keyType.length);
  return Buffer.concat([head, publicKey]).toString("base64");
}

/** The key of a line as the protocol sends it: base64 of its 32 bytes. */
export function publicKeyOf(encoded: string): string {
  return Buffer.from(encoded, "base64").subarray(-publicKeyBytes).toString("base64");
}

/** A key that a phone uses for everything it runs over SSH. */
export function phoneLineText(id: string, publicKey: Uint8Array): string {
  return phoneText(id, encodedKey(publicKey));
}

function phoneText(id: string, encoded: string): string {
  return `restrict,command="${phoneCommand(id)}" ${keyType} ${encoded} whaleshark-phone-${id}`;
}

/** A key that can run `command` and nothing else, until `expires`. */
export function pairLineText(input: {
  id: string;
  instance: string;
  publicKey: Uint8Array;
  command: string;
  /** The value of `expiry-time`. */
  expires: string;
}): string {
  const { id, instance, publicKey, command, expires } = input;
  const line = `restrict,expiry-time="${expires}",command="${command}" ${keyType} ${encodedKey(publicKey)} whaleshark-pair-${instance}-${id}`;
  if (!parseOwnLine(line, instance)) throw new Error("The line for authorized_keys is not valid");
  return line;
}

/**
 * The key of another computer, which joined this hub or may give work to this one. It can run
 * `command` and nothing else.
 */
export function computerLineText(input: {
  kind: "hub" | "link";
  id: string;
  instance: string;
  publicKey: Uint8Array;
  command: string;
}): string {
  const { kind, id, instance, publicKey, command } = input;
  const line = `restrict,command="${command}" ${keyType} ${encodedKey(publicKey)} whaleshark-${kind}-${instance}-${id}`;
  if (!parseOwnLine(line, instance)) throw new Error("The line for authorized_keys is not valid");
  return line;
}

/**
 * The line when Whaleshark wrote it and nobody changed it since. A phone belongs to the user, and
 * a one-time key or a computer that joined to the server `instance` that wrote it.
 */
export function parseOwnLine(line: string, instance: string): OwnLine | undefined {
  const phone = phoneLine.exec(line);
  if (phone) {
    const [, encoded, id] = phone;
    return line === phoneText(id!, encoded!)
      ? { kind: "phone", id: id!, key: encoded! }
      : undefined;
  }
  const computer = computerLine.exec(line);
  if (computer) {
    const [, command, encoded, name, owner, id] = computer;
    return owner === instance && command!.includes(` ${name}-take ${id}`)
      ? { kind: name === "hub" ? "hub" : "link", id: id!, key: encoded!, command: command! }
      : undefined;
  }
  const [, command, encoded, owner, id] = pairLine.exec(line) ?? [];
  return owner === instance && command!.includes(` pair ${id}`)
    ? { kind: "pair", id: id!, key: encoded! }
    : undefined;
}
