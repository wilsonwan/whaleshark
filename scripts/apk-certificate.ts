import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { readBounded } from "./android-bounded-read.ts";
import { readVersions, versionsLimit } from "./android-sdk-install.ts";
import { releaseKind, type ReleaseKind } from "./release-manifest.ts";
import { androidVersionCode } from "./release-version.ts";

const outputLimit = 64 * 1024;

export const certificateFiles: Readonly<Record<ReleaseKind, string>> = {
  stable: "apps/android/signing-certificate.txt",
  nightly: "apps/android/nightly-signing-certificate.txt",
};
const applicationIds: Readonly<Record<ReleaseKind, string>> = {
  stable: "io.github.wilsonwan.whaleshark",
  nightly: "io.github.wilsonwan.whaleshark.nightly",
};

export function expectedDigest(path: string, kind: ReleaseKind = "stable") {
  const missing = new Error(
    `No expected signing certificate is set. Add ${certificateFiles[kind]}.`,
  );
  let file: string;
  try {
    file = readBounded(path, 66).toString();
  } catch {
    throw missing;
  }
  if (!/^[a-f0-9]{64}\r?\n$/.test(file)) throw missing;
  return file.trim();
}

interface Result {
  status: number | null;
  stdout: Buffer;
  stderr: Buffer;
  error?: NodeJS.ErrnoException;
}

type Run = (command: string, args: string[], options: { maxBuffer: number }) => Result;

export function buildTool(home: string | undefined, name: "apksigner" | "aapt2" | "dexdump") {
  if (!home) throw new Error("ANDROID_HOME is not set.");
  const catalog = readBounded("apps/android/gradle/libs.versions.toml", versionsLimit);
  const version = readVersions(catalog.toString()).get("android-buildTools");
  if (!version || !/^\d+\.\d+\.\d+(?:-rc\d+)?$/.test(version))
    throw new Error("Invalid Android build-tools version.");
  return join(home, "build-tools", version, name);
}

export function verifySchemes(apk: string, run: Run = spawnSync, home = process.env.ANDROID_HOME) {
  const path = resolve(apk);
  // Starting verification at API 24 makes apksigner check v2 as well as v3.
  const report = run(
    buildTool(home, "apksigner"),
    ["verify", "--verbose", "--min-sdk-version", "24", path],
    {
      maxBuffer: outputLimit,
    },
  );
  const output = report.stdout?.toString();
  if (
    report.status !== 0 ||
    !/^Verified using v1 scheme .*: false$/m.test(output) ||
    !/^Verified using v2 scheme .*: true$/m.test(output) ||
    !/^Verified using v3 scheme .*: true$/m.test(output)
  ) {
    throw new Error("The release must use APK signature schemes v2 and v3 only.");
  }
  // API 24 skips checking v1 when v2 verifies. A v1 signature also has a JAR signature file.
  const entries = run("jar", ["tf", path], { maxBuffer: 1024 * 1024 });
  if (entries.status !== 0 || /^META-INF\/[^/\r\n]+\.SF$/im.test(entries.stdout.toString())) {
    throw new Error("The release must not contain a v1 signature.");
  }
}

/** Checks that the APK is the build of `version`: the id of its kind, that version and its code. */
export function verifyIdentity(
  apk: string,
  version: string,
  run: Run = spawnSync,
  home = process.env.ANDROID_HOME,
) {
  const result = run(buildTool(home, "aapt2"), ["dump", "badging", resolve(apk)], {
    maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error("Could not read the APK's manifest.");
  const found = /^package: name='([^']*)' versionCode='([^']*)' versionName='([^']*)'/.exec(
    result.stdout.toString(),
  );
  if (!found) throw new Error("Invalid aapt2 output.");
  const [, id, code, name] = found;
  if (name !== version) throw new Error(`The APK is version ${name}, not ${version}.`);
  const kind = releaseKind(version);
  if (id !== applicationIds[kind])
    throw new Error(`The APK's id is ${id}, not the ${kind} app's ${applicationIds[kind]}.`);
  const expected = String(androidVersionCode(version));
  if (code !== expected) throw new Error(`The APK's version code is ${code}, not ${expected}.`);
}

export function verifyApk(
  apk: string,
  expectedFile: string,
  run: Run = spawnSync,
  home = process.env.ANDROID_HOME,
  kind: ReleaseKind = "stable",
) {
  const expected = expectedDigest(expectedFile, kind);
  const result = run(
    buildTool(home, "apksigner"),
    ["verify", "--print-certs", "--min-sdk-version", "34", resolve(apk)],
    { maxBuffer: outputLimit },
  );
  if (
    result.error?.code === "ENOBUFS" ||
    result.stdout?.length + result.stderr?.length > outputLimit
  ) {
    throw new Error("apksigner printed more than 64 KiB.");
  }
  if (result.error || result.status === null) throw new Error("Could not run apksigner.");
  if (result.status !== 0) throw new Error("The APK is not signed.");
  const output = result.stdout.toString();
  const signers = [...output.matchAll(/^Signer #(\d+) certificate SHA-256 digest: (.*)$/gm)];
  if (signers.length !== 1) throw new Error(`The APK has ${signers.length} signers; expected 1.`);
  const [, number, digest] = signers[0]!;
  if (number !== "1" || !/^[a-f0-9]{64}$/.test(digest))
    throw new Error("Invalid apksigner output.");
  if (digest !== expected)
    throw new Error(`The APK is signed with ${digest}, not the expected ${expected}.`);
  const dn = /^Signer #1 certificate DN: (.+)$/m.exec(output)?.[1];
  if (dn?.split(/,\s*/).includes("CN=Android Debug"))
    throw new Error("The APK is signed with a debug key.");
}
