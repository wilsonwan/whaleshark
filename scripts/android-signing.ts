import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appVersion } from "./release-version.ts";

const apk = "apps/android/app/build/outputs/apk/release/app-release.apk";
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

export function writeKeystore(env: NodeJS.ProcessEnv) {
  const encoded = secret(env, "ANDROID_RELEASE_KEYSTORE");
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
  for (const name of [storeName, "whaleshark-expected.txt"]) {
    const path = tempFile(env, name);
    try {
      rmSync(path, { force: true });
    } catch {
      throw new Error("Could not remove the signing files.");
    }
  }
}

const gradleArgs = ["assembleRelease", "--no-build-cache", "--no-daemon", "--max-workers=4"];

type RunGradle = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; stdio: "ignore" },
) => { status: number | null };

export function buildSignedApk(env: NodeJS.ProcessEnv, run: RunGradle = spawnSync) {
  const signing = {
    WHALESHARK_SIGNING_KEYSTORE: tempFile(env, storeName),
    WHALESHARK_SIGNING_STORE_PASSWORD: secret(env, "ANDROID_RELEASE_STORE_PASSWORD"),
    WHALESHARK_SIGNING_KEY_ALIAS: secret(env, "ANDROID_RELEASE_KEY_ALIAS"),
    WHALESHARK_SIGNING_KEY_PASSWORD: secret(env, "ANDROID_RELEASE_KEY_PASSWORD"),
  };
  const buildEnv: NodeJS.ProcessEnv = { ...env, ...signing };
  for (const key of Object.keys(buildEnv)) {
    if (key.startsWith("ANDROID_RELEASE_")) delete buildEnv[key];
  }
  const result = run("./gradlew", gradleArgs, {
    cwd: "apps/android",
    env: buildEnv,
    stdio: "ignore",
  });
  if (result.status !== 0) throw new Error("The signed Android release build failed.");
}

export async function packageApk(source = apk) {
  const name = `whaleshark-android-${appVersion()}.apk`;
  const target = join(dirname(source), name);
  renameSync(source, target);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(target)) hash.update(chunk);
  writeFileSync(target + ".sha256", `${hash.digest("hex")}  ${name}\n`);
}

export function checkSigning(env: NodeJS.ProcessEnv) {
  const expected = tempFile(env, "whaleshark-expected.txt");
  const testEnv = {
    ...env,
    ANDROID_RELEASE_KEY_ALIAS: "throwaway",
    ANDROID_RELEASE_STORE_PASSWORD: randomBytes(32).toString("hex"),
    ANDROID_RELEASE_KEY_PASSWORD: randomBytes(32).toString("hex"),
  };
  const keytool = (args: string[]) => {
    const result = spawnSync(
      "keytool",
      [
        ...args,
        "-keystore",
        storeName,
        "-alias",
        testEnv.ANDROID_RELEASE_KEY_ALIAS,
        "-storepass:env",
        "ANDROID_RELEASE_STORE_PASSWORD",
      ],
      { cwd: env.RUNNER_TEMP, env: testEnv, maxBuffer: 65536 },
    );
    if (result.status !== 0)
      throw new Error("Could not prepare the throwaway signing certificate.");
    return result.stdout;
  };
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
    "ANDROID_RELEASE_KEY_PASSWORD",
  ]);
  buildSignedApk(testEnv);
  const digest = createHash("sha256")
    .update(keytool(["-exportcert"]))
    .digest("hex");
  const verify = (fingerprint: string) => {
    writeFileSync(expected, fingerprint + "\n");
    return spawnSync(process.execPath, ["scripts/verify-apk.ts", apk, expected], {
      env,
      encoding: "utf8",
      maxBuffer: 65536,
    });
  };
  if (verify(digest).status !== 0) throw new Error("The throwaway signature did not verify.");
  const wrong = "0".repeat(64);
  const mismatch = verify(wrong);
  if (
    mismatch.status !== 1 ||
    !mismatch.stderr.includes(`The APK is signed with ${digest}, not the expected ${wrong}.`)
  ) {
    throw new Error("The verifier did not reject the wrong certificate.");
  }

  const partial = spawnSync("./gradlew", gradleArgs, {
    cwd: "apps/android",
    env: { ...env, WHALESHARK_SIGNING_KEY_ALIAS: testEnv.ANDROID_RELEASE_KEY_ALIAS },
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });
  const message =
    "Release signing needs all of: WHALESHARK_SIGNING_KEYSTORE, WHALESHARK_SIGNING_STORE_PASSWORD, WHALESHARK_SIGNING_KEY_PASSWORD.";
  if (partial.status !== 1 || !partial.stderr.includes(message)) {
    throw new Error("Gradle did not reject incomplete signing settings as expected.");
  }
}
