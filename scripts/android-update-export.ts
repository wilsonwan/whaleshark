import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { keyLimit, signatureLimit, verify } from "../apps/desktop/src/update/signature.ts";
import { readSignedList } from "../apps/desktop/src/update/signed-list.ts";
import { limits, payload } from "./release-manifest.ts";
import { testSignature } from "./test-release-signature.ts";

const version = "1.2.3";

const apk = payload(version).find((file) => file.group === "android")!.name;

function read(sums: string) {
  try {
    return Object.fromEntries(readSignedList(Buffer.from(sums, "latin1")));
  } catch (caught) {
    if (!(caught instanceof Error) || caught.name !== "Error") throw caught;
    return null;
  }
}

function fill(sums: string, size: number, entry: (name: string) => string) {
  let left = size - sums.length;
  for (let index = 100; left > 0; index++) {
    const length = left >= 300 ? 100 : left > 195 ? 50 : left - 67;
    sums += entry(String(index).padEnd(length, "x"));
    left = size - sums.length;
  }
  return sums;
}

function lists() {
  const entry = (name: string) => `${createHash("sha256").update(name).digest("hex")}  ${name}\n`;
  const names = payload(version).map(({ name }) => name);
  const lines = names.map(entry);
  const good = lines.join("");
  const needed = entry(apk);
  const added = (name: string) => good + entry(name);
  const mac = entry(`Whaleshark-${version}-arm64.dmg`);
  const filler = entry("a".repeat(128));
  const cases: [name: string, sums: string][] = [
    ["today's files", good],
    ["extra file first", mac + good],
    ["extra file in the middle", lines.toSpliced(3, 0, mac).join("")],
    ["extra file last", good + mac],
    ["reversed", lines.toReversed().join("")],
    ["only the APK", needed],
    ["everything but the APK", good.replace(needed, "")],
    ...names
      .filter((name) => name !== apk)
      .map((name): [string, string] => [`without ${name}`, good.replace(entry(name), "")]),
    ["APK twice", good + needed],
    ["APK twice with another digest", good + "0".repeat(64) + needed.slice(64)],
    ["unknown file twice", mac + good + mac],
    ["names that differ in case", added("extra") + entry("EXTRA")],
    ["empty", ""],
    ["no final newline", good.trimEnd()],
    ["blank line last", good + "\n"],
    ["blank line first", "\n" + good],
    ["blank line in the middle", lines.toSpliced(3, 0, "\n").join("")],
    ["carriage returns", good.replaceAll("\n", "\r\n")],
    ["byte order mark", "\u00ef\u00bb\u00bf" + good],
    ["one space", good + mac.replace("  ", " ")],
    ["three spaces", good + mac.replace("  ", "   ")],
    ["binary marker", good + mac.replace("  ", " *")],
    ["tab", good + mac.replace("  ", "\t")],
    ["uppercase digest", good + mac.slice(0, 64).toUpperCase() + mac.slice(64)],
    ["short digest", good + mac.slice(1)],
    ["long digest", good + "a" + mac],
    ["digest that is not hex", good + "g" + mac.slice(1)],
    ["no name", added("")],
    ["comment", good + "# comment\n"],
    ["name of 128 characters", good + filler],
    ["name of 129 characters", added("a".repeat(129))],
    ["every allowed character", added("_aZ09._-")],
    ...[
      "folder/file",
      "../file",
      "/file",
      "folder\\file",
      ".file",
      "..",
      "-file",
      "two words",
      "file ",
      "file+1",
      "file%20",
      "file:1",
      "file\0",
      "file\t",
      "caf\u00e9",
      "file\u00a0",
      "file\u0085",
    ].map((name): [string, string] => [`name ${JSON.stringify(name)}`, added(name)]),
    ["another version", good.replaceAll(version, "1.2.4")],
    ["another version's APK", good.replaceAll(apk, apk.replace(version, "1.2.4"))],
    [
      "both versions",
      good +
        payload("1.2.4")
          .filter(({ group }) => group !== "list")
          .map(({ name }) => entry(name))
          .join(""),
    ],
    ["at the size limit", fill(good, limits.sums, entry)],
    ["over the size limit", fill(good, limits.sums + 1, entry)],
  ];
  return cases.map(([name, sums]) => {
    const { keyText, armour } = testSignature(Buffer.from(sums, "latin1"));
    const files = read(sums);
    return { name, sums, key: keyText, signature: armour(), files, apk: files?.[apk] ?? null };
  });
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
    apk,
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
