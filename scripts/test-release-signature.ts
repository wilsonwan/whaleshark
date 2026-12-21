import { createHash, generateKeyPairSync, sign } from "node:crypto";
import type { ReleaseKind } from "./release-manifest.ts";

function field(value: string | Buffer) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(value.length);
  return Buffer.concat([size, Buffer.from(value)]);
}

export function testSignature(
  message: Buffer,
  kind: ReleaseKind = "stable",
  { publicKey, privateKey } = generateKeyPairSync("ed25519"),
) {
  const namespace = kind === "stable" ? "whaleshark-release" : "whaleshark-nightly";
  const key = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const algorithm = field("ssh-ed25519");
  const blob = Buffer.concat([algorithm, field(key)]);
  const keyText = `ssh-ed25519 ${blob.toString("base64")} ${namespace}\n`;
  const magic = Buffer.from("SSHSIG");
  const parameters = [field(namespace), field(""), field("sha512")];
  const data = Buffer.concat([
    magic,
    ...parameters,
    field(createHash("sha512").update(message).digest()),
  ]);
  const signature = sign(null, data, privateKey);
  const fields = {
    magic,
    version: Buffer.from([0, 0, 0, 1]),
    key: field(blob),
    namespace: parameters[0],
    reserved: parameters[1],
    hash: parameters[2],
    signature: field(Buffer.concat([algorithm, field(signature)])),
  };
  function armour(overrides: Partial<typeof fields> = {}, extra = Buffer.alloc(0)) {
    return `-----BEGIN SSH SIGNATURE-----\n${Buffer.concat([...Object.values({ ...fields, ...overrides }), extra]).toString("base64")}\n-----END SSH SIGNATURE-----\n`;
  }
  return { keyText, armour, field, signature, blob };
}
