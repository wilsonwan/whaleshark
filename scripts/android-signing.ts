import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { certificateFiles, expectedDigest, verifySchemes } from "./apk-certificate.ts";
import { readRelease } from "./android-setup-export.ts";
import { releaseKind } from "./release-manifest.ts";
import { appVersion, buildVersion, checkVersion, nightlyVariable } from "./release-version.ts";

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
const cachedGradleArgs = ["assembleRelease", "--max-workers=4"];

type RunGradle = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; stdio: "ignore" },
) => { status: number | null };

export function signingList(env: NodeJS.ProcessEnv) {
  if (env.SERVER_RELEASE !== "true") return;
  const path = resolve(tempFile(env, "server-release"), "server-release.json");
  checkVersion(readRelease(path).version, buildVersion(appVersion(), env));
  return path;
}

export function buildSignedApk(
  env: NodeJS.ProcessEnv,
  run: RunGradle = spawnSync,
  options: { isolated?: boolean } = {},
) {
  const isolated = options.isolated ?? true;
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
  const buildEnv: NodeJS.ProcessEnv = { ...env, ...signing };
  for (const key of Object.keys(buildEnv)) {
    if (Object.values(secretPrefixes).some((name) => key.startsWith(name))) delete buildEnv[key];
  }
  const args = [
    ...(isolated ? isolatedGradleArgs : cachedGradleArgs),
    ...(list ? [`-Pwhaleshark.serverRelease=${list}`] : []),
  ];
  if (isolated) {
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
  const result = run("./gradlew", args, {
    cwd: "apps/android",
    env: buildEnv,
    stdio: "ignore",
  });
  if (result.status !== 0) throw new Error("The signed Android release build failed.");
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

export interface CheckSigningDeps {
  runGradle?: (
    command: string,
    args: string[],
    options: {
      cwd: string;
      env: NodeJS.ProcessEnv;
      stdio?: "ignore";
      encoding?: "utf8";
      maxBuffer?: number;
    },
  ) => { status: number | null; stderr?: string };
  keytool?: (args: string[], cwd: string, env: NodeJS.ProcessEnv) => Buffer;
  verifySchemes?: (path: string) => void;
  verifyApk?: (
    apkPath: string,
    expectedPath: string,
    env: NodeJS.ProcessEnv,
  ) => { status: number | null; stderr: string };
  packageApk?: () => Promise<void>;
}

export async function checkSigning(env: NodeJS.ProcessEnv, deps: CheckSigningDeps = {}) {
  const runGradle = deps.runGradle ?? spawnSync;
  const runKeytool =
    deps.keytool ??
    ((args: string[], cwd: string, keytoolEnv: NodeJS.ProcessEnv) => {
      const result = spawnSync("keytool", args, { cwd, env: keytoolEnv, maxBuffer: 65536 });
      if (result.status !== 0)
        throw new Error("Could not prepare the throwaway signing certificate.");
      return result.stdout;
    });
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
  const keytool = (args: string[]) =>
    runKeytool(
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
  const partialEnv = { ...env, WHALESHARK_SIGNING_KEY_ALIAS: testEnv[names.alias] };
  const missingStore = {
    ...partialEnv,
    WHALESHARK_SIGNING_KEYSTORE: tempFile(env, storeName),
    WHALESHARK_SIGNING_STORE_PASSWORD: testEnv[names.storePassword],
    WHALESHARK_SIGNING_KEY_PASSWORD: testEnv[names.keyPassword],
  };
  for (const debugEnv of [partialEnv, missingStore]) {
    const debug = runGradle("./gradlew", ["assembleDebug", "--max-workers=4"], {
      cwd: "apps/android",
      env: { ...debugEnv, [nightlyVariable]: undefined },
      stdio: "ignore",
    });
    if (debug.status !== 0) throw new Error("Release signing settings broke the debug build.");
  }
  const generate = [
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
  ];
  keytool(generate);
  buildSignedApk(
    testEnv,
    (command, args, options) => runGradle(command, [...args, ":app:testReleaseSigning"], options),
    { isolated: false },
  );
  checkSchemes(apk);
  const digest = createHash("sha256")
    .update(keytool(["-exportcert"]))
    .digest("hex");
  const verify = (fingerprint: string) => {
    writeFileSync(expected, fingerprint + "\n");
    return runVerifyApk(apk, expected, env);
  };
  if (verify(digest).status !== 0) throw new Error("The throwaway signature did not verify.");
  testEnv[names.alias] = "different";
  keytool(generate);
  const wrong = createHash("sha256")
    .update(keytool(["-exportcert"]))
    .digest("hex");
  const mismatch = verify(wrong);
  if (
    mismatch.status !== 1 ||
    !mismatch.stderr.includes(`The APK is signed with ${digest}, not the expected ${wrong}.`)
  ) {
    throw new Error("The verifier did not reject the wrong certificate.");
  }

  const partial = runGradle("./gradlew", cachedGradleArgs, {
    cwd: "apps/android",
    env: partialEnv,
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });
  const message =
    "Release signing needs all of: WHALESHARK_SIGNING_KEYSTORE, WHALESHARK_SIGNING_STORE_PASSWORD, WHALESHARK_SIGNING_KEY_PASSWORD.";
  if (partial.status !== 1 || !(partial.stderr ?? "").includes(message)) {
    throw new Error("Gradle did not reject incomplete signing settings as expected.");
  }
  if (list) await runPackageApk();
}
