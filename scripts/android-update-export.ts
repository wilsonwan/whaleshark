import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { keyLimit, signatureLimit, verify } from "../apps/desktop/src/update/signature.ts";
import { readSignedList } from "../apps/desktop/src/update/signed-list.ts";
import { compareVersions, parseVersion } from "../apps/server/src/bundle/version.ts";
import { limits, parseNightly, payload, type ReleaseKind } from "./release-manifest.ts";
import { androidVersionCode } from "./release-version.ts";
import { testSignature } from "./test-release-signature.ts";

const version = "1.2.3";

/** The DER header of an Ed25519 private key, from RFC 8410. The 32 bytes of the seed follow it. */
const ed25519Pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");

function exampleKey(name: string) {
  const seed = createHash("sha256").update(`Whaleshark example key, not for releases: ${name}`);
  const privateKey = createPrivateKey({
    key: Buffer.concat([ed25519Pkcs8Prefix, seed.digest()]),
    format: "der",
    type: "pkcs8",
  });
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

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
    const { keyText, armour } = testSignature(
      Buffer.from(sums, "latin1"),
      "stable",
      exampleKey(`list ${name}`),
    );
    const files = read(sums);
    return { name, sums, key: keyText, signature: armour(), files, apk: files?.[apk] ?? null };
  });
}

const nightly = "1.2.3-nightly.20261222.1";

/** Signatures of a nightly's list, each judged for the kind of build that reads it. */
function nightlySignatures() {
  const sums = payload(nightly)
    .map(({ name }) => `${createHash("sha256").update(name).digest("hex")}  ${name}\n`)
    .join("");
  const message = Buffer.from(sums, "latin1");
  const own = testSignature(message, "nightly", exampleKey("nightly"));
  const stable = testSignature(message, "stable", exampleKey("stable"));
  const cases: [name: string, kind: ReleaseKind, signature: string, key: string][] = [
    ["nightly", "nightly", own.armour(), own.keyText],
    [
      "nightly with carriage returns",
      "nightly",
      own.armour().replaceAll("\n", "\r\n"),
      own.keyText,
    ],
    ["stable read as nightly", "nightly", stable.armour(), stable.keyText],
    ["nightly read as stable", "stable", own.armour(), own.keyText],
    [
      "nightly key with the stable namespace",
      "nightly",
      own.armour({ namespace: own.field("whaleshark-release") }),
      own.keyText,
    ],
    [
      "nightly signature with a key named stable",
      "nightly",
      own.armour(),
      own.keyText.replace("whaleshark-nightly", "whaleshark-release"),
    ],
    [
      "stable signature with a key named nightly",
      "nightly",
      stable.armour(),
      stable.keyText.replace("whaleshark-release", "whaleshark-nightly"),
    ],
    [
      "signed by the stable key",
      "nightly",
      stable.armour({ namespace: stable.field("whaleshark-nightly") }),
      own.keyText,
    ],
  ];
  return cases.map(([name, kind, signature, key]) => ({
    name,
    kind,
    signature,
    key,
    sums,
    ok: verify(message, signature, key, kind).ok,
  }));
}

/** Versions, whether each is a nightly and the version code of its build. */
function nightlyVersions() {
  const versions = [
    nightly,
    "0.0.1-nightly.20261222.99",
    "999.999.999-nightly.20991231.1",
    "0.0.1-nightly.20240229.1",
    "0.0.1-nightly.20230229.1",
    "0.0.1-nightly.20261322.1",
    "0.0.1-nightly.20261200.1",
    "0.0.1-nightly.20261222.0",
    "0.0.1-nightly.20261222.01",
    "0.0.1-nightly.20261222.100",
    "0.0.1-nightly.19991222.1",
    "0.0.1-nightly.2026122.1",
    "0.0.0-nightly.20261222.1",
    "01.0.1-nightly.20261222.1",
    "1000.0.1-nightly.20261222.1",
    "0.0.1-nightly.20261222",
    "0.0.1-Nightly.20261222.1",
    "0.0.1-beta.20261222.1",
    "0.0.1-nightly.20261222.1+build",
    "v0.0.1-nightly.20261222.1",
    " 0.0.1-nightly.20261222.1",
    "0.0.1",
    "",
  ];
  return versions.map((version) => {
    const nightly = !!parseNightly(version);
    return { version, nightly, code: nightly ? androidVersionCode(version) : null };
  });
}

/** Pairs of nightlies, and whether the first is newer by SemVer. */
function nightlyOrder() {
  const versions = [
    "0.0.1-nightly.20261222.1",
    "0.0.1-nightly.20261222.2",
    "0.0.1-nightly.20261222.10",
    "0.0.1-nightly.20261223.1",
    "0.0.1-nightly.20270101.1",
    "0.0.2-nightly.20261201.1",
    "0.0.10-nightly.20261201.1",
    "0.1.0-nightly.20261201.1",
    "1.0.0-nightly.20261101.1",
  ];
  const order = (a: string, b: string) => compareVersions(parseVersion(a)!, parseVersion(b)!);
  return versions.flatMap((version) =>
    versions.map((running) => ({ version, running, newer: order(version, running) > 0 })),
  );
}

/** What the desktop app's own code makes of signed lists, for the Android app to agree with. */
export function updateExamples() {
  const [{ sums }] = lists();
  const message = Buffer.from(sums, "latin1");
  const { keyText, armour, field, signature, blob } = testSignature(
    message,
    "stable",
    exampleKey("stable"),
  );
  const other = testSignature(message, "stable", exampleKey("other"));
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
    ["wrong key", good, other.keyText],
    ["signed by another key", other.armour()],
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
    nightlySignatures: nightlySignatures(),
    nightlyVersions: nightlyVersions(),
    nightlyOrder: nightlyOrder(),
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
