import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { certificateFiles, expectedDigest, verifySchemes } from "./apk-certificate.ts";
import { releaseLint } from "./android-ci.ts";
import { repeatFailedDownloads, type RetryTools } from "./android-download-retries.ts";
import { readRelease } from "./android-setup-export.ts";
import { releaseKind } from "./release-manifest.ts";
import { appVersion, buildVersion, checkVersion, nightlyVariable } from "./release-version.ts";
import { shownFailure, silentFailure, type StepResult } from "./step-failure.ts";

const apk = "apps/android/app/build/outputs/apk/release/app-release.apk";
const signingFolder = "whaleshark-signing";
const storeName = "whaleshark-release.jks";

function tempFile(env: NodeJS.ProcessEnv, name: string) {
  if (!env.RUNNER_TEMP) throw new Error("RUNNER_TEMP is not set.");
  return join(env.RUNNER_TEMP, name);
}

function secret(env: NodeJS.ProcessEnv, name: string) {
  const value = env[name];
  if (!value) throw new Error(`The secret ${name} is not set.`);
  return value;
}

const secretPrefixes = {
  stable: "ANDROID_RELEASE_",
  nightly: "ANDROID_NIGHTLY_",
} as const;

function secretPrefix(env: NodeJS.ProcessEnv) {
  return secretPrefixes[releaseKind(buildVersion(appVersion(), env))];
}

function withoutSigning(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const prefixes = [...Object.values(secretPrefixes), "WHALESHARK_SIGNING_"];
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !prefixes.some((prefix) => name.startsWith(prefix))),
  );
}

export function writeKeystore(env: NodeJS.ProcessEnv) {
  const encoded = secret(env, secretPrefix(env) + "KEYSTORE");
  const path = tempFile(env, storeName);
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded)
    throw new Error("The release keystore is not valid base64.");
  try {
    writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
  } catch {
    throw new Error("Could not write the release keystore.");
  }
}

export function cleanSigningFiles(env: NodeJS.ProcessEnv) {
  for (const name of [storeName, "whaleshark-expected.txt", signingFolder]) {
    const path = tempFile(env, name);
    try {
      rmSync(path, { force: true, recursive: name === signingFolder });
    } catch {
      throw new Error("Could not remove the signing files.");
    }
  }
}

const isolatedGradleArgs = [
  "assembleRelease",
  "--no-build-cache",
  "--no-daemon",
  "--max-workers=4",
];
const compileGradleArgs = [":app:compileReleaseJavaWithJavac", "--max-workers=4"];
const cachedGradleArgs = ["assembleRelease", "--exclude-task", releaseLint, "--max-workers=4"];

const gradleOptions = {
  cwd: "apps/android",
  stdio: ["ignore", "ignore", "pipe"],
  encoding: "utf8",
  maxBuffer: Infinity,
} satisfies SpawnSyncOptionsWithStringEncoding;

type RunGradle = (
  command: string,
  args: string[],
  options: typeof gradleOptions & { env: NodeJS.ProcessEnv },
) => StepResult;

export function signingList(env: NodeJS.ProcessEnv) {
  if (env.SERVER_RELEASE !== "true") return;
  const path = resolve(tempFile(env, "server-release"), "server-release.json");
  checkVersion(readRelease(path).version, buildVersion(appVersion(), env));
  return path;
}

const buildFailure = "The signed Android release build failed.";

export function buildSignedApk(env: NodeJS.ProcessEnv, run: RunGradle = spawnSync) {
  const result = runSignedBuild(env, run, isolatedGradleArgs);
  if (result.status !== 0) throw silentFailure(buildFailure, result);
}

function runSignedBuild(
  env: NodeJS.ProcessEnv,
  run: RunGradle,
  gradleArgs: readonly string[],
): StepResult {
  if (releaseKind(buildVersion(appVersion(), env)) === "nightly")
    expectedDigest(certificateFiles.nightly, "nightly");
  const list = signingList(env);
  const prefix = secretPrefix(env);
  const signing = {
    WHALESHARK_SIGNING_KEYSTORE: tempFile(env, storeName),
    WHALESHARK_SIGNING_STORE_PASSWORD: secret(env, prefix + "STORE_PASSWORD"),
    WHALESHARK_SIGNING_KEY_ALIAS: secret(env, prefix + "KEY_ALIAS"),
    WHALESHARK_SIGNING_KEY_PASSWORD: secret(env, prefix + "KEY_PASSWORD"),
  };
  const args = [...gradleArgs, ...(list ? [`-Pwhaleshark.serverRelease=${list}`] : [])];
  if (gradleArgs === isolatedGradleArgs) {
    const directory = tempFile(env, signingFolder);
    try {
      mkdirSync(directory, { mode: 0o700, recursive: true });
    } catch {
      throw new Error("Could not prepare the signing directory.");
    }
    args.push(
      `-Dorg.gradle.daemon.registry.base=${join(directory, "daemon")}`,
      `--project-cache-dir=${join(directory, "project")}`,
    );
  }
  return run("./gradlew", args, {
    ...gradleOptions,
    env: { ...withoutSigning(env), ...signing },
  });
}

export async function packageApk(env: NodeJS.ProcessEnv, source = apk) {
  const name = `whaleshark-android-${buildVersion(appVersion(), env)}.apk`;
  const target = join(dirname(source), name);
  renameSync(source, target);
  const hash = createHash("sha256");
  const streamBytes: AsyncIterable<Buffer> = createReadStream(target);
  for await (const chunk of streamBytes) hash.update(chunk);
  writeFileSync(target + ".sha256", `${hash.digest("hex")}  ${name}\n`);
}

/** Proves that signing settings that are incomplete, or name no keystore, leave a debug build alone. */
export function checkDebugBuilds(jobEnv: NodeJS.ProcessEnv, runGradle: RunGradle = spawnSync) {
  const env = withoutSigning(jobEnv);
  const incomplete = { ...env, WHALESHARK_SIGNING_KEY_ALIAS: "throwaway" };
  const missingStore = {
    ...incomplete,
    WHALESHARK_SIGNING_KEYSTORE: tempFile(env, storeName),
    WHALESHARK_SIGNING_STORE_PASSWORD: randomBytes(32).toString("hex"),
    WHALESHARK_SIGNING_KEY_PASSWORD: randomBytes(32).toString("hex"),
  };
  for (const debugEnv of [incomplete, missingStore]) {
    const debug = runGradle("./gradlew", ["assembleDebug", "--max-workers=4"], {
      ...gradleOptions,
      env: { ...debugEnv, [nightlyVariable]: undefined },
    });
    if (debug.status !== 0)
      throw shownFailure(
        "The debug build failed with incomplete or unusable signing settings.",
        debug,
      );
  }
}

export interface CheckSigningDeps {
  retry?: RetryTools;
  runGradle?: RunGradle;
  keytool?: (
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
  ) => StepResult & { stdout: Buffer };
  verifySchemes?: (path: string) => void;
  verifyApk?: (
    apkPath: string,
    expectedPath: string,
    env: NodeJS.ProcessEnv,
  ) => { status: number | null; stderr: string };
  packageApk?: () => Promise<void>;
}

/** Makes a signing key for this run alone, and the settings that sign with it. */
function throwawaySigning(env: NodeJS.ProcessEnv, deps: CheckSigningDeps) {
  const runKeytool =
    deps.keytool ??
    ((args: string[], cwd: string, keytoolEnv: NodeJS.ProcessEnv) =>
      spawnSync("keytool", args, { cwd, env: keytoolEnv, maxBuffer: 65536 }));
  const prefix = secretPrefix(env);
  const names = {
    alias: prefix + "KEY_ALIAS",
    storePassword: prefix + "STORE_PASSWORD",
    keyPassword: prefix + "KEY_PASSWORD",
  };
  const testEnv: NodeJS.ProcessEnv = {
    ...env,
    [names.alias]: "throwaway",
    [names.storePassword]: randomBytes(32).toString("hex"),
    [names.keyPassword]: randomBytes(32).toString("hex"),
  };
  const keytool = (args: string[]) => {
    const result = runKeytool(
      [
        ...args,
        "-keystore",
        storeName,
        "-alias",
        testEnv[names.alias]!,
        "-storepass:env",
        names.storePassword,
      ],
      env.RUNNER_TEMP!,
      testEnv,
    );
    if (result.status !== 0)
      throw shownFailure("Could not prepare the throwaway signing certificate.", result);
    return result.stdout;
  };
  const generate = () =>
    keytool([
      "-genkeypair",
      "-keyalg",
      "RSA",
      "-keysize",
      "2048",
      "-dname",
      "CN=Whaleshark Test",
      "-storetype",
      "JKS",
      "-keypass:env",
      names.keyPassword,
    ]);
  generate();
  return { testEnv, names, keytool, generate };
}

/**
 * Compiles the release as `checkSigning` does, so that the build cache then holds the result for it.
 * A build without signing settings compiles other code, because it names its commit.
 */
export async function compileRelease(jobEnv: NodeJS.ProcessEnv, deps: CheckSigningDeps = {}) {
  const { testEnv } = throwawaySigning(withoutSigning(jobEnv), deps);
  const compiled = await repeatFailedDownloads(
    () => runSignedBuild(testEnv, deps.runGradle ?? spawnSync, compileGradleArgs),
    deps.retry,
  );
  if (compiled.status !== 0) throw shownFailure("The Android release did not compile.", compiled);
}

export async function checkSigning(jobEnv: NodeJS.ProcessEnv, deps: CheckSigningDeps = {}) {
  const env = withoutSigning(jobEnv);
  const runGradle = deps.runGradle ?? spawnSync;
  const checkSchemes = deps.verifySchemes ?? verifySchemes;
  const runVerifyApk =
    deps.verifyApk ??
    ((apkPath: string, expectedPath: string, verifyEnv: NodeJS.ProcessEnv) =>
      spawnSync(process.execPath, ["scripts/verify-apk.ts", apkPath, expectedPath], {
        env: verifyEnv,
        encoding: "utf8",
        maxBuffer: 65536,
      }));
  const runPackageApk = deps.packageApk ?? (() => packageApk(env));
  const list = signingList(env);
  const expected = tempFile(env, "whaleshark-expected.txt");
  const { testEnv, names, keytool, generate } = throwawaySigning(env, deps);
  const partialEnv = { ...env, WHALESHARK_SIGNING_KEY_ALIAS: testEnv[names.alias] };
  const built = await repeatFailedDownloads(
    () =>
      runSignedBuild(
        testEnv,
        (command, args, options) =>
          runGradle(command, [...args, ":app:testReleaseSigning"], options),
        cachedGradleArgs,
      ),
    deps.retry,
  );
  if (built.status !== 0) throw shownFailure(buildFailure, built);
  checkSchemes(apk);
  const digest = createHash("sha256")
    .update(keytool(["-exportcert"]))
    .digest("hex");
  const verify = (fingerprint: string) => {
    writeFileSync(expected, fingerprint + "\n");
    return runVerifyApk(apk, expected, env);
  };
  const match = verify(digest);
  if (match.status !== 0) throw shownFailure("The throwaway signature did not verify.", match);
  testEnv[names.alias] = "different";
  generate();
  const wrong = createHash("sha256")
    .update(keytool(["-exportcert"]))
    .digest("hex");
  const mismatch = verify(wrong);
  if (
    mismatch.status !== 1 ||
    !mismatch.stderr.includes(`The APK is signed with ${digest}, not the expected ${wrong}.`)
  ) {
    throw shownFailure("The verifier did not reject the wrong certificate.", mismatch);
  }

  const partial = runGradle("./gradlew", cachedGradleArgs, {
    ...gradleOptions,
    env: partialEnv,
  });
  const message =
    "Release signing needs all of: WHALESHARK_SIGNING_KEYSTORE, WHALESHARK_SIGNING_STORE_PASSWORD, WHALESHARK_SIGNING_KEY_PASSWORD.";
  if (partial.status !== 1 || !(partial.stderr ?? "").includes(message)) {
    throw shownFailure("Gradle did not reject incomplete signing settings as expected.", partial);
  }
  if (list) await runPackageApk();
}
