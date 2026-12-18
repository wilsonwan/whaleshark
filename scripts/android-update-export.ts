import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { keyLimit, signatureLimit, verify } from "../apps/desktop/src/update/signature.ts";
import { limits, payload, readSums } from "./release-manifest.ts";
import { testSignature } from "./test-release-signature.ts";

const version = "1.2.3";

function accepted(sums: string) {
  try {
    return readSums(Buffer.from(sums, "latin1")).version;
  } catch (caught) {
    if (!(caught instanceof Error) || caught.name !== "Error") throw caught;
    return null;
  }
}

function lists() {
  const digest = (name: string) => createHash("sha256").update(name).digest("hex");
  const lines = payload(version).map(({ name }) => `${digest(name)}  ${name}\n`);
  const good = lines.join("");
  const cases = [
    good,
    "",
    good.trimEnd(),
    good + "\n",
    good + lines[0],
    lines.slice(1).join(""),
    lines.slice(0, -1).join(""),
    [lines[1], lines[0], ...lines.slice(2)].join(""),
    good.replaceAll("\n", "\r\n"),
    good.replace("  ", " "),
    good.replace("  ", " *"),
    good.replace(lines[3].slice(0, 64), lines[3].slice(0, 64).toUpperCase()),
    good.replace(lines[3].slice(0, 64), lines[3].slice(0, 63)),
    good.replace(lines[3], lines[3].replace(version, "1.2.4")),
    good.replaceAll(version, "1.2.4"),
    good.replaceAll(version, "0.0.0"),
    good.replaceAll(version, "01.2.3"),
    good.replaceAll(version, "1000.0.0"),
    good.replace(".apk\n", ".apk\u00a0\n"),
    "x".repeat(limits.sums + 1),
  ];
  return cases.map((sums) => ({ sums, version: accepted(sums) }));
}

/** What the desktop app's own code makes of signed lists, for the Android app to agree with. */
export function updateExamples() {
  const [{ sums }] = lists();
  const message = Buffer.from(sums, "latin1");
  const { keyText, armour, field, signature, blob } = testSignature(message);
  const good = armour();
  const inner = (type: string, bytes: Buffer, extra = "") =>
    field(Buffer.concat([field(type), field(bytes), Buffer.from(extra)]));
  const keyLine = (bytes: Buffer) => `ssh-ed25519 ${bytes.toString("base64")} whaleshark-release\n`;
  const raw = blob.subarray(-32);
  const signatures: [name: string, signature: string, key?: string, sums?: string][] = [
    ["good", good],
    ["no final newline", good.trimEnd()],
    ["carriage returns", good.replaceAll("\n", "\r\n")],
    ["key without a newline", good, keyText.trimEnd()],
    ["altered list", good, keyText, sums.replace("a", "b")],
    ["longer list", good, keyText, sums + "\n"],
    ["wrong key", good, testSignature(message).keyText],
    ["signed by another key", testSignature(message).armour()],
    ["wrong namespace", armour({ namespace: field("other") })],
    ["wrong magic", armour({ magic: Buffer.from("SSHSIg") })],
    ["wrong version", armour({ version: Buffer.from([0, 0, 0, 2]) })],
    ["reserved field", armour({ reserved: field("x") })],
    ["wrong hash", armour({ hash: field("sha256") })],
    ["wrong type", armour({ signature: inner("ssh-rsa", signature) })],
    ["short signature", armour({ signature: inner("ssh-ed25519", signature.subarray(1)) })],
    ["altered signature", armour({ signature: inner("ssh-ed25519", Buffer.alloc(64)) })],
    ["trailing inner data", armour({ signature: inner("ssh-ed25519", signature, "x") })],
    ["trailing data", armour({}, Buffer.of(1))],
    ["trailing text", good + "text"],
    ["trailing line", good + "\n"],
    ["endless field", armour({ signature: Buffer.from([255, 255, 255, 255]) })],
    ["cut field", armour({ signature: Buffer.alloc(3) })],
    ["bad base64", good.replace("U1", "!U1")],
    ["unpadded base64", good.replace("=\n-----END", "\n-----END")],
    ["blank line", good.replace("\n", "\n\n")],
    ["other armour", good.replaceAll("SSH SIGNATURE", "PGP SIGNATURE")],
    ["no armour end", good.split("-----END")[0]],
    ["empty", ""],
    ["too long", good.padEnd(signatureLimit + 1)],
    ["key with another name", good, keyText.replace("whaleshark-release", "test")],
    ["two keys", good, keyText.repeat(2)],
    ["long key", good, keyText.padEnd(keyLimit + 1)],
    ["key type", good, keyLine(Buffer.concat([field("ssh-rsa"), field(raw)]))],
    ["short key", good, keyLine(Buffer.concat([field("ssh-ed25519"), field(raw.subarray(1))]))],
    ["trailing key data", good, keyLine(Buffer.concat([blob, Buffer.of(0)]))],
  ];
  return {
    limits: { sums: limits.sums, signature: signatureLimit, key: keyLimit, apk: limits.android },
    apk: payload(version).find((file) => file.group === "android")!.name,
    lists: lists(),
    signatures: signatures.map(([name, text, key = keyText, signed = sums]) => ({
      name,
      signature: text,
      key,
      sums: signed,
      ok: verify(Buffer.from(signed, "latin1"), text, key).ok,
    })),
  };
}

export function writeUpdateExamples(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(updateExamples()));
}
