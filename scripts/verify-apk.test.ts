import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { verifyApk } from "./apk-certificate.ts";

const digest = "9dce0873299e17d1e7b3735941641cbc03e50c866047867c9511379f61762305";
const other = "efc1ee10d6e5013ebb2762071dc59cd842d1ec867661f943c1452dfd184576b9";
const debug = "3ad1c6a9fcd45471a7116af6038161324524b5f4217c122e1f89979fcfa70420";
const signed = `Signer #1 certificate DN: CN=First
Signer #1 certificate SHA-256 digest: ${digest}
Signer #1 certificate SHA-1 digest: b7511d185d4ecf5e96e3a799139a976f8946f3f0
Signer #1 certificate MD5 digest: 6d8ce4e343b30bb39c47597214a4cffa
`;
const second = `Signer #2 certificate DN: CN=Second
Signer #2 certificate SHA-256 digest: ${other}
Signer #2 certificate SHA-1 digest: b4dc4caf4abface5b6657d6ae0652b28bebdf14e
Signer #2 certificate MD5 digest: 72dc988b57a933dcb100a50a40bc84bf
`;
const debugSigned = `Signer #1 certificate DN: CN=Android Debug, O=Android, C=US
Signer #1 certificate SHA-256 digest: ${debug}
Signer #1 certificate SHA-1 digest: 7bec1f5e4be1b77653948032db04133187952bb1
Signer #1 certificate MD5 digest: 4154f4ce5ada1976ce8975fb21c196ff
`;

let root: string;
let file: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-apk-"));
  file = join(root, "certificate.txt");
  writeFileSync(file, digest + "\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function verify(stdout: string, status = 0, stderr = "", error?: NodeJS.ErrnoException) {
  verifyApk(
    "app.apk",
    file,
    (command, args, options) => {
      expect(command).toBe(join("/sdk", "build-tools", "36.0.0", "apksigner"));
      expect(args).toEqual([
        "verify",
        "--print-certs",
        "--min-sdk-version",
        "34",
        resolve("app.apk"),
      ]);
      expect(options.maxBuffer).toBe(65536);
      return { stdout: Buffer.from(stdout), stderr: Buffer.from(stderr), status, error };
    },
    "/sdk",
  );
}

test("only the signer's certificate counts, even with warnings", () => {
  verify(signed);
  verify(`WARNING: Signer #2 certificate SHA-256 digest: ${other}\n${signed}`);
});

test("a different certificate reports both public fingerprints", () => {
  writeFileSync(file, other + "\n");
  expect(() => verify(signed)).toThrow(
    `The APK is signed with ${digest}, not the expected ${other}.`,
  );
});

test("a debug key cannot sign a release even if its digest is supplied", () => {
  writeFileSync(file, debug + "\n");
  expect(() => verify(debugSigned)).toThrow("The APK is signed with a debug key.");
});

test("two signers fail even if the first matches", () => {
  expect(() => verify(signed + second)).toThrow("The APK has 2 signers; expected 1.");
  expect(() => verify(signed + second.replace(other, "malformed"))).toThrow(
    "The APK has 2 signers; expected 1.",
  );
});

test("a malformed signer line cannot pass or supply a diagnostic", () => {
  expect(() => verify(second.replace(other, digest))).toThrow(
    new Error("Invalid apksigner output."),
  );
  expect(() => verify(signed.replace(digest, "bad"))).toThrow(
    new Error("Invalid apksigner output."),
  );
});

test("an unsigned or unverifiable APK fails regardless of stdout", () => {
  expect(() => verify("", 1, "DOES NOT VERIFY\nERROR: Missing META-INF/MANIFEST.MF\n")).toThrow(
    "The APK is not signed.",
  );
  expect(() => verify(signed, 1)).toThrow("The APK is not signed.");
  expect(() => verify("")).toThrow("The APK has 0 signers; expected 1.");
  expect(() => verify("", 1, "", new Error())).toThrow("Could not run apksigner.");
});

test("64 KiB includes warnings on stderr and counts bytes", () => {
  const warnings = "x".repeat(65536 - signed.length);
  verify(signed, 0, warnings);
  const message = "apksigner printed more than 64 KiB.";
  expect(() => verify(signed, 0, warnings + "x")).toThrow(message);
  expect(() => verify(signed + warnings.slice(1) + "é")).toThrow(message);
  expect(() => verify("", 1, "", Object.assign(new Error(), { code: "ENOBUFS" }))).toThrow(message);
});

test("the expected file must contain just one lowercase digest and a line ending", () => {
  const message =
    "No expected signing certificate is set. Add apps/android/signing-certificate.txt.";
  rmSync(file);
  expect(() => verify(signed)).toThrow(message);
  for (const content of [
    digest,
    digest.toUpperCase() + "\n",
    digest + "\n\n",
    digest + "\nextra\n",
    "x\n",
  ]) {
    writeFileSync(file, content);
    expect(() => verify(signed)).toThrow(message);
  }
  writeFileSync(file, digest + "\r\n");
  verify(signed);
});
