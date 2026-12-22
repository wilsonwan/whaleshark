import { createHash } from "node:crypto";
import { isIP, isIPv6 } from "node:net";
import { maxPairingTextBytes, type PairingCode } from "@whaleshark/protocol";

const types = [
  "ssh-ed25519",
  "ecdsa-sha2-nistp256",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp521",
  "ssh-rsa",
];
export const validUser = (user: string) => /^[a-z_][a-z0-9_.-]{0,31}$/.test(user);
const validPort = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65535;
// The hosts the Android app accepts.
const validHost = (host: string) =>
  isIP(host) ? !host.includes("%") : /^[A-Za-z0-9._][A-Za-z0-9._-]{0,252}$/.test(host);
const validName = (name: string) =>
  /^[ -~]{1,64}$/.test(name) && !!name.trim() && !/[/@]/.test(name);

/** The name to show for this computer: the one the person gave it when a code can hold that. */
export function computerName(hostname: string, displayName = "") {
  const label = hostname.split(".", 1)[0]!;
  return [displayName, label].find(validName)?.trim() ?? "Linux computer";
}

export interface Key {
  type: string;
  encoded: string;
}

interface Pin extends Key {
  address: string;
  port: number;
}

export function validKey({ type, encoded }: Key) {
  if (!types.includes(type) || encoded.length > 1368) return false;
  const bytes = Buffer.from(encoded, "base64");
  const canonical = bytes.toString("base64");
  return (
    (canonical === encoded || canonical.replace(/=+$/, "") === encoded) &&
    bytes.length >= 5 + type.length &&
    bytes.length <= 1024 &&
    bytes.readUInt32BE() === type.length &&
    bytes.toString("latin1", 4, 4 + type.length) === type
  );
}

export function sameKey(a: Key, b: Key) {
  return a.type === b.type && a.encoded.replace(/=+$/, "") === b.encoded.replace(/=+$/, "");
}

/** The keys in what `ssh-keyscan` printed for exactly this address and port, best type first. */
export function hostKeys(output: string, address: string, port: number): Key[] {
  const expected = port === 22 ? address : `[${address}]:${port}`;
  const keys: Key[] = [];
  for (const line of output.split("\n")) {
    if (line.startsWith("#")) continue;
    const [host, type, encoded] = line.trim().split(/\s+/);
    if (host === expected && type && encoded && validKey({ type, encoded }))
      keys.push({ type, encoded });
  }
  return keys.sort((a, b) => types.indexOf(a.type) - types.indexOf(b.type));
}

export interface Computer {
  name: string;
  user: string;
}

/** `seed` is the private half of the one-time key. */
export function pairingText(
  { name, user }: Computer,
  pins: readonly Pin[],
  seed: Uint8Array,
): string | undefined {
  if (
    !validName(name) ||
    !validUser(user) ||
    seed.length !== 32 ||
    pins.length < 1 ||
    pins.length > 4 ||
    new Set(pins.map((pin) => `${pin.address} ${pin.port}`)).size !== pins.length
  )
    return undefined;
  let text = `whaleshark-pair 1\nname ${name}\nuser ${user}\n`;
  for (const pin of pins) {
    const { address, port, type, encoded } = pin;
    if (!validHost(address) || !validPort(port) || !validKey(pin)) return undefined;
    const host = isIPv6(address) ? `[${address}]` : address;
    text += `addr ${host} ${port} ${type} ${encoded}\n`;
  }
  return `${text}once ${Buffer.from(seed).toString("base64").replace(/=$/, "")}\n`;
}

// A version 15 symbol at level M holds 412 bytes in byte mode.
const comfortableBytes = 412;

export interface Reachable {
  address: string;
  port: number;
  keys: readonly Key[];
  tailnet: boolean;
}

/**
 * The code for the addresses, best first. The first address may take what a code can hold; more
 * addresses are added while the code stays easy to scan.
 */
export function pairingCode(
  computer: Computer,
  reachable: readonly Reachable[],
  seed: Uint8Array,
): Pick<PairingCode, "text" | "addresses" | "omitted"> | undefined {
  const pins: Pin[] = [];
  const omitted: string[] = [];
  let text: string | undefined;
  for (const { address, port, keys } of reachable) {
    const limit = pins.length ? comfortableBytes : maxPairingTextBytes;
    let next: string | undefined;
    const pin = keys
      .map((key) => ({ ...key, address, port }))
      .find((candidate) => {
        next = pairingText(computer, [...pins, candidate], seed);
        return next !== undefined && next.length <= limit;
      });
    if (pin) {
      pins.push(pin);
      text = next;
    } else omitted.push(address);
  }
  if (text === undefined) return undefined;
  return {
    text,
    omitted,
    addresses: pins.map(({ address, port, type, encoded }) => ({
      address,
      port,
      type,
      fingerprint: fingerprint(encoded),
    })),
  };
}

function fingerprint(encoded: string) {
  const digest = createHash("sha256").update(Buffer.from(encoded, "base64")).digest("base64");
  return `SHA256:${digest.replace(/=$/, "")}`;
}

/** The six digits that the phone and the app both show for a phone's key. */
export function phoneNumber(oneTimeKey: Uint8Array, phoneKey: Uint8Array): string {
  const digest = createHash("sha256")
    .update("whaleshark-phone-number 1\n")
    .update(oneTimeKey)
    .update(phoneKey)
    .digest();
  return String(digest.readUInt32BE() % 1_000_000).padStart(6, "0");
}
