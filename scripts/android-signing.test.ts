import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { buildSignedApk, cleanSigningFiles, packageApk, writeKeystore } from "./android-signing.ts";
import { appVersion } from "./release-version.ts";

let root: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  root = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "ws-signing-"));
  env = {
    RUNNER_TEMP: root,
    ANDROID_RELEASE_KEYSTORE: randomBytes(32).toString("base64"),
    ANDROID_RELEASE_STORE_PASSWORD: randomBytes(16).toString("hex"),
    ANDROID_RELEASE_KEY_ALIAS: randomBytes(8).toString("hex"),
    ANDROID_RELEASE_KEY_PASSWORD: randomBytes(16).toString("hex"),
  };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("each empty or absent secret fails by name before running Gradle", () => {
  for (const name of Object.keys(env).filter((key) => key.startsWith("ANDROID_RELEASE_"))) {
    for (const value of [undefined, ""]) {
      const incomplete = { ...env, [name]: value };
      const run = () =>
        name === "ANDROID_RELEASE_KEYSTORE"
          ? writeKeystore(incomplete)
          : buildSignedApk(incomplete, () => {
              throw new Error("Unexpected Gradle call");
            });
      expect(run).toThrow(new Error(`The secret ${name} is not set.`));
    }
  }
});

test("the keystore is private, cannot overwrite a file and is removed even on retry", () => {
  const store = join(root, "whaleshark-release.jks");
  const expected = join(root, "whaleshark-expected.txt");
  writeKeystore(env);
  expect(statSync(store).mode & 0o777).toBe(0o600);
  expect(readFileSync(store).toString("base64") === env.ANDROID_RELEASE_KEYSTORE).toBe(true);
  expect(() => writeKeystore(env)).toThrow(new Error("Could not write the release keystore."));
  writeFileSync(expected, "");
  cleanSigningFiles(env);
  cleanSigningFiles(env);
  expect(existsSync(store)).toBe(false);
  expect(existsSync(expected)).toBe(false);
});

test("a missing runner directory or malformed keystore fails without echoing the input", () => {
  expect(() => writeKeystore({ ...env, RUNNER_TEMP: undefined })).toThrow(
    new Error("RUNNER_TEMP is not set."),
  );
  expect(() =>
    writeKeystore({ ...env, ANDROID_RELEASE_KEYSTORE: env.ANDROID_RELEASE_KEYSTORE + "!" }),
  ).toThrow(new Error("The release keystore is not valid base64."));
});

test("the Gradle build receives the path and credentials only in its environment", () => {
  let called = false;
  buildSignedApk(env, (command, args, options) => {
    called = true;
    expect(command).toBe("./gradlew");
    expect(args).toEqual(["assembleRelease", "--no-build-cache", "--no-daemon", "--max-workers=4"]);
    expect(options.cwd).toBe("apps/android");
    expect(options.stdio).toBe("ignore");
    const child = options.env;
    expect(child.WHALESHARK_SIGNING_KEYSTORE === join(root, "whaleshark-release.jks")).toBe(true);
    for (const key of ["STORE_PASSWORD", "KEY_ALIAS", "KEY_PASSWORD"]) {
      expect(child["WHALESHARK_SIGNING_" + key] === env["ANDROID_RELEASE_" + key]).toBe(true);
    }
    expect(Object.keys(child).some((key) => key.startsWith("ANDROID_RELEASE_"))).toBe(false);
    return { status: 0 };
  });
  expect(called).toBe(true);
  expect(() =>
    buildSignedApk(env, () => ({ status: 1, stderr: env.ANDROID_RELEASE_KEY_PASSWORD })),
  ).toThrow(new Error("The signed Android release build failed."));
});

test("the release filename and sha256sum entry use the app version", async () => {
  const file = join(root, "app-release.apk");
  writeFileSync(file, "abc");
  await packageApk(file);
  const name = `whaleshark-android-${appVersion()}.apk`;
  expect(existsSync(file)).toBe(false);
  expect(readFileSync(join(root, name), "utf8")).toBe("abc");
  expect(readFileSync(join(root, name + ".sha256"), "utf8")).toBe(
    `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  ${name}\n`,
  );
});
