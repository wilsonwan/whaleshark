import { createHash } from "node:crypto";
import { isIP, isIPv6 } from "node:net";

const types = [
  "ssh-ed25519",
  "ecdsa-sha2-nistp256",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp521",
  "ssh-rsa",
];
export const validUser = (user: string) => /^[a-z_][a-z0-9_.-]{0,31}$/.test(user);
export const validPort = (port: unknown): port is number =>
  typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535;
const validName = (name: string) =>
  /^[ -~]{1,64}$/.test(name) && !!name.trim() && !/[/@]/.test(name);

export function computerName(hostname: string) {
  const label = hostname.split(".", 1)[0]!;
  return validName(label) ? label.trim() : "Linux computer";
}

interface Key {
  type: string;
  encoded: string;
}

interface Pin extends Key {
  address: string;
  tailnet: boolean;
}

function validKey({ type, encoded }: Key) {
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
  port: number;
}

export function pairingText({ name, user, port }: Computer, pins: Pin[]): string | undefined {
  if (
    !validName(name) ||
    !validUser(user) ||
    !validPort(port) ||
    pins.length < 1 ||
    pins.length > 4 ||
    new Set(pins.map((pin) => pin.address)).size !== pins.length
  )
    return;
  let text = `whaleshark-pair 1\nname ${name}\nuser ${user}\n`;
  for (const pin of pins) {
    const { address, type, encoded } = pin;
    if (!isIP(address) || address.includes("%") || !validKey(pin)) return;
    const host = isIPv6(address) ? `[${address}]` : address;
    text += `addr ${host} ${port} ${type} ${encoded}\n`;
  }
  return Buffer.byteLength(text) <= 2048 ? text : undefined;
}

// A version 25 symbol at level M holds 997 bytes in byte mode.
const qrBytes = 997;

export function pairingCode(
  computer: Computer,
  scans: { address: string; tailnet: boolean; output: string }[],
) {
  const pins: Pin[] = [];
  const omitted: string[] = [];
  for (const { address, tailnet, output } of scans) {
    const keys = hostKeys(output, address, computer.port);
    const pin = keys
      .map((key) => ({ ...key, address, tailnet }))
      .find((candidate) => {
        const text = pairingText(computer, [candidate]);
        return text && text.length <= qrBytes;
      });
    if (pin) pins.push(pin);
    else if (keys.length) omitted.push(address);
    if (pins.length === 4) break;
  }
  while (pins.length) {
    const text = pairingText(computer, pins);
    if (text && text.length <= qrBytes) {
      const addresses = pins.map(({ address, type, encoded, tailnet }) => ({
        address,
        type,
        tailnet,
        fingerprint:
          "SHA256:" +
          createHash("sha256")
            .update(Buffer.from(encoded, "base64"))
            .digest("base64")
            .replace(/=$/, ""),
      }));
      return { kind: "code" as const, name: computer.name, text, addresses, omitted };
    }
    omitted.unshift(pins.pop()!.address);
  }
  return omitted.length ? { kind: "too-large" as const, omitted } : { kind: "no-answer" as const };
}
