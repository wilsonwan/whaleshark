import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";

const algorithm = "ssh-ed25519";
const namespace = "whaleshark-release";
const magic = Buffer.from("SSHSIG");
export const keyLimit = 1024;
export const signatureLimit = 4096;

class Invalid extends Error {}

function requireField(valid: boolean, reason: string) {
  if (!valid) throw new Invalid(reason);
}

function decode(text: string) {
  const bytes = Buffer.from(text, "base64");
  requireField(bytes.length > 0 && bytes.toString("base64") === text, "Invalid base64.");
  return bytes;
}

function reader(bytes: Buffer) {
  let offset = 0;
  function take(length: number) {
    requireField(length <= bytes.length - offset, "Truncated SSH field.");
    const start = offset;
    offset += length;
    return bytes.subarray(start, offset);
  }
  const uint = () => take(4).readUInt32BE();
  return {
    take,
    uint,
    string: () => take(uint()),
    end: () => requireField(offset === bytes.length, "Unexpected trailing data."),
  };
}

function string(value: string | Buffer) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(value.length);
  return Buffer.concat([length, Buffer.from(value)]);
}

export function parseReleaseKey(text: string) {
  requireField(Buffer.byteLength(text) <= keyLimit, "Release key too large.");
  const match = /^ssh-ed25519 ([A-Za-z0-9+/=]+) whaleshark-release(?:\r?\n)?$/.exec(text);
  if (!match) throw new Invalid("Invalid release key line.");
  const blob = decode(match[1]);
  const key = reader(blob);
  requireField(key.string().equals(Buffer.from(algorithm)), "Invalid public key type.");
  const raw = key.string();
  requireField(raw.length === 32, "Invalid public key length.");
  key.end();
  return { blob, raw };
}

export function verify(
  sumsBytes: Uint8Array,
  sigText: string,
  keyText: string,
): { ok: true } | { ok: false; reason: string } {
  try {
    const { blob, raw } = parseReleaseKey(keyText);
    requireField(Buffer.byteLength(sigText) <= signatureLimit, "Signature too large.");
    const lines = sigText.replace(/\r?\n$/, "").split(/\r?\n/);
    requireField(
      lines.shift() === "-----BEGIN SSH SIGNATURE-----" &&
        lines.pop() === "-----END SSH SIGNATURE-----" &&
        lines.length > 0 &&
        lines.every(Boolean),
      "Invalid signature armour.",
    );
    const envelope = reader(decode(lines.join("")));
    requireField(envelope.take(6).equals(magic), "Invalid signature magic.");
    requireField(envelope.uint() === 1, "Unsupported signature version.");
    requireField(envelope.string().equals(blob), "Unexpected signing key.");
    requireField(envelope.string().equals(Buffer.from(namespace)), "Invalid signature namespace.");
    requireField(envelope.string().length === 0, "Nonempty reserved field.");
    requireField(envelope.string().equals(Buffer.from("sha512")), "Invalid signature hash.");
    const inner = reader(envelope.string());
    envelope.end();
    requireField(inner.string().equals(Buffer.from(algorithm)), "Invalid signature type.");
    const signature = inner.string();
    requireField(signature.length === 64, "Invalid signature length.");
    inner.end();
    const signedData = Buffer.concat([
      magic,
      string(namespace),
      string(""),
      string("sha512"),
      string(createHash("sha512").update(sumsBytes).digest()),
    ]);
    const key = createPublicKey({
      format: "der",
      type: "spki",
      key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]),
    });
    requireField(verifySignature(null, signedData, key, signature), "Signature does not match.");
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Invalid ? error.message : "Invalid signature." };
  }
}
