import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { releaseLint } from "./android-ci.ts";
import {
  buildSignedApk,
  checkDebugBuilds,
  checkSigning,
  cleanSigningFiles,
  compileRelease,
  packageApk,
  writeKeystore,
} from "./android-signing.ts";
import { appVersion } from "./release-version.ts";
import { writeServerRelease } from "./server-release.ts";
import type { StepResult } from "./step-failure.ts";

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
    expect(args).toContain("assembleRelease");
    expect(args).toContain("--no-build-cache");
    expect(args).toContain("--no-daemon");
    expect(args).toContain("--max-workers=4");
    expect(options.cwd).toBe("apps/android");
    expect(options.stdio).toEqual(["ignore", "ignore", "pipe"]);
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
  await packageApk({}, file);
  const name = `whaleshark-android-${appVersion()}.apk`;
  expect(existsSync(file)).toBe(false);
  expect(readFileSync(join(root, name), "utf8")).toBe("abc");
  expect(readFileSync(join(root, name + ".sha256"), "utf8")).toBe(
    `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  ${name}\n`,
  );
});

test("signing cannot leave credentials in daemon logs, project history or diagnostics", () => {
  writeKeystore(env);
  const values = [
    env.ANDROID_RELEASE_KEY_ALIAS!,
    env.ANDROID_RELEASE_STORE_PASSWORD!,
    env.ANDROID_RELEASE_KEY_PASSWORD!,
    env.ANDROID_RELEASE_KEYSTORE!,
    join(root, "whaleshark-release.jks"),
  ];
  const containsSecret = (text: string) => values.some((value) => text.includes(value));
  let invoked = false;
  const build = () =>
    buildSignedApk(env, (_command, args, options) => {
      invoked = true;
      expect(containsSecret(args.join(" "))).toBe(false);
      expect(options.stdio).toEqual(["ignore", "ignore", "pipe"]);
      const prefix = "-Dorg.gradle.daemon.registry.base=";
      const base =
        args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length) ??
        join(root, "gradle", "daemon");
      const cachePrefix = "--project-cache-dir=";
      const cache =
        args.find((arg) => arg.startsWith(cachePrefix))?.slice(cachePrefix.length) ??
        join(root, ".gradle");
      mkdirSync(cache, { recursive: true });
      writeFileSync(join(cache, "executionHistory.bin"), values.join("\n"));
      const directory = join(base, "9.9.3");
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, "daemon-1.out.log"), values.join("\n"));
      return { status: 1, stderr: values.join("\n") };
    });
  expect(build).toThrow(new Error("The signed Android release build failed."));
  expect(invoked).toBe(true);
  cleanSigningFiles(env);
  for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (file.isFile())
      expect(containsSecret(readFileSync(join(file.parentPath, file.name), "utf8"))).toBe(false);
  }
});

test("only a checked matching release reaches Gradle as one absolute argument", () => {
  const temp = join(root, "runner temp");
  const dir = join(temp, "server-release");
  mkdirSync(dir, { recursive: true });
  const withList = { ...env, RUNNER_TEMP: temp, SERVER_RELEASE: "true" };
  const args: string[] = [];
  const build = (input: NodeJS.ProcessEnv) =>
    buildSignedApk(input, (_, values) => {
      args.push(...values.filter((value) => value.startsWith("-P")));
      return { status: 0 };
    });
  build(env);
  expect(args).toEqual([]);
  expect(() => build(withList)).toThrow();
  for (const arch of ["x64", "arm64"])
    writeFileSync(join(dir, `whaleshark-server-${appVersion()}-linux-${arch}.tar.gz`), arch);
  const { path } = writeServerRelease([dir]);
  build(withList);
  expect(args).toEqual(["-Pwhaleshark.serverRelease=" + path]);
  const version = appVersion();
  const otherVersion = version === "0.0.1" ? "0.0.2" : "0.0.1";
  writeFileSync(path, readFileSync(path, "utf8").replaceAll(version, otherVersion));
  expect(() => build(withList)).toThrow(/but the app/);
  expect(args).toHaveLength(1);
});

test("a nightly build takes only its own server list and names its APK by the nightly version", async () => {
  const version = `${appVersion()}-nightly.20261222.1`;
  const dir = join(root, "server-release");
  mkdirSync(dir);
  const secrets = ["STORE_PASSWORD", "KEY_ALIAS", "KEY_PASSWORD"].map((name) => [
    "ANDROID_NIGHTLY_" + name,
    name,
  ]);
  const nightly = {
    RUNNER_TEMP: root,
    ...Object.fromEntries(secrets),
    SERVER_RELEASE: "true",
    WHALESHARK_NIGHTLY_VERSION: version,
  };
  const list = (built: string) => {
    for (const arch of ["x64", "arm64"])
      writeFileSync(join(dir, `whaleshark-server-${built}-linux-${arch}.tar.gz`), arch);
    writeServerRelease([dir]);
    rmSync(join(dir, `whaleshark-server-${built}-linux-x64.tar.gz`));
    rmSync(join(dir, `whaleshark-server-${built}-linux-arm64.tar.gz`));
  };
  const built: (string | undefined)[] = [];
  const build = () =>
    buildSignedApk(nightly, (_command, _args, options) => {
      built.push(options.env.WHALESHARK_NIGHTLY_VERSION);
      return { status: 0 };
    });
  list(appVersion());
  expect(build).toThrow(/but the app/);
  list(version);
  build();
  expect(built).toEqual([version]);
  const file = join(root, "app-release.apk");
  writeFileSync(file, "abc");
  await packageApk(nightly, file);
  const name = `whaleshark-android-${version}.apk`;
  expect(readFileSync(join(root, name + ".sha256"), "utf8")).toContain(`  ${name}\n`);
});

test("a build uses only the signing secrets of its version's kind and hides both from Gradle", () => {
  const nightly: NodeJS.ProcessEnv = {
    ...env,
    WHALESHARK_NIGHTLY_VERSION: `${appVersion()}-nightly.20261222.1`,
  };
  expect(() => writeKeystore(nightly)).toThrow("The secret ANDROID_NIGHTLY_KEYSTORE is not set.");
  const names = ["STORE_PASSWORD", "KEY_ALIAS", "KEY_PASSWORD"];
  for (const name of names) {
    expect(() => buildSignedApk(nightly, () => ({ status: 0 }))).toThrow(
      `The secret ANDROID_NIGHTLY_${name} is not set.`,
    );
    nightly["ANDROID_NIGHTLY_" + name] = "nightly " + name;
  }
  nightly.ANDROID_NIGHTLY_KEYSTORE = Buffer.from("nightly store").toString("base64");
  writeKeystore(nightly);
  expect(readFileSync(join(root, "whaleshark-release.jks"), "utf8")).toBe("nightly store");
  const signedWith = (input: NodeJS.ProcessEnv) => {
    let child: NodeJS.ProcessEnv = {};
    buildSignedApk(input, (_command, _args, options) => {
      child = options.env;
      return { status: 0 };
    });
    expect(Object.keys(child).filter((key) => /^ANDROID_(RELEASE|NIGHTLY)_/.test(key))).toEqual([]);
    return names.map((name) => child["WHALESHARK_SIGNING_" + name]);
  };
  expect(signedWith(nightly)).toEqual(names.map((name) => "nightly " + name));
  const stable = { ...nightly, WHALESHARK_NIGHTLY_VERSION: "" };
  expect(signedWith(stable)).toEqual(names.map((name) => env["ANDROID_RELEASE_" + name]));
});

const builtReleaseApk = "apps/android/app/build/outputs/apk/release/app-release.apk";
const incompleteSigningMessage =
  "Release signing needs all of: WHALESHARK_SIGNING_KEYSTORE, WHALESHARK_SIGNING_STORE_PASSWORD, WHALESHARK_SIGNING_KEY_PASSWORD.";

function signingCheckFixture() {
  const gradleCalls: { args: string[]; hasKeystore: boolean; nightly?: string }[] = [];
  const schemeApks: string[] = [];
  const verifiedCalls: { apkPath: string; expected: string }[] = [];
  let packaged = false;
  const certA = Buffer.from("cert-a");
  const certB = Buffer.from("cert-b");
  const digestA = createHash("sha256").update(certA).digest("hex");
  const digestB = createHash("sha256").update(certB).digest("hex");

  return {
    gradleCalls,
    schemeApks,
    verifiedCalls,
    digestA,
    digestB,
    packaged: () => packaged,
    deps: {
      runGradle: (
        _command: string,
        args: string[],
        options: { env: NodeJS.ProcessEnv },
      ): StepResult => {
        gradleCalls.push({
          args,
          hasKeystore: Boolean(options.env.WHALESHARK_SIGNING_KEYSTORE),
          nightly: options.env.WHALESHARK_NIGHTLY_VERSION,
        });
        if (args[0] === "assembleRelease" && !args.includes(":app:testReleaseSigning")) {
          return { status: 1, stderr: incompleteSigningMessage };
        }
        return { status: 0 };
      },
      keytool: (args: string[]) => {
        if (args[0] === "-exportcert") {
          return { status: 0, stdout: args.includes("different") ? certB : certA };
        }
        return { status: 0, stdout: Buffer.alloc(0) };
      },
      verifySchemes: (path: string) => {
        schemeApks.push(path);
      },
      verifyApk: (apkPath: string, expectedPath: string) => {
        const expected = readFileSync(expectedPath, "utf8").trim();
        verifiedCalls.push({ apkPath, expected });
        if (expected === digestA) return { status: 0, stderr: "" };
        return {
          status: 1,
          stderr: `The APK is signed with ${digestA}, not the expected ${expected}.`,
        };
      },
      packageApk: async () => {
        packaged = true;
      },
    },
  };
}

test("checkSigning runs a single cached release build and verifies every signing check on the built APK", async () => {
  const fixture = signingCheckFixture();
  await checkSigning({ RUNNER_TEMP: root }, fixture.deps);

  const withoutLint = ["assembleRelease", "--exclude-task", releaseLint];
  expect(fixture.gradleCalls.map((call) => call.args)).toEqual([
    [...withoutLint, "--max-workers=4", ":app:testReleaseSigning"],
    [...withoutLint, "--max-workers=4"],
  ]);
  for (const call of fixture.gradleCalls) {
    expect(call.args).not.toContain("--no-build-cache");
    expect(call.args).not.toContain("--no-daemon");
  }
  expect(fixture.schemeApks).toEqual([builtReleaseApk]);
  expect(fixture.verifiedCalls).toEqual([
    { apkPath: builtReleaseApk, expected: fixture.digestA },
    { apkPath: builtReleaseApk, expected: fixture.digestB },
  ]);
  expect(fixture.packaged()).toBe(false);
});

test("compileRelease compiles with a throwaway key, as checkSigning later does", async () => {
  const calls: { args: string[]; given: NodeJS.ProcessEnv }[] = [];
  const runGradle = (_: string, args: string[], { env: given }: { env: NodeJS.ProcessEnv }) => {
    calls.push({ args, given });
    return { status: 0 };
  };
  await compileRelease(env, { ...signingCheckFixture().deps, runGradle });
  expect(calls.map(({ args }) => args)).toEqual([
    [":app:compileReleaseJavaWithJavac", "--max-workers=4"],
  ]);
  const { given } = calls[0]!;
  for (const name of ["STORE_PASSWORD", "KEY_ALIAS", "KEY_PASSWORD"]) {
    const value = given["WHALESHARK_SIGNING_" + name];
    expect(value).toBeTruthy();
    expect(value === env["ANDROID_RELEASE_" + name]).toBe(false);
  }
  expect(given.WHALESHARK_SIGNING_KEYSTORE).toBe(join(root, "whaleshark-release.jks"));
});

test("compileRelease shows why the release did not compile", async () => {
  const fixture = signingCheckFixture();
  const runGradle = () => ({ status: 1, stderr: "e: Unresolved reference" });
  await expect(
    compileRelease({ RUNNER_TEMP: root }, { ...fixture.deps, runGradle }),
  ).rejects.toThrow("e: Unresolved reference\n\nThe Android release did not compile.");
});

test("a nightly rehearsal builds and refuses the release under the nightly version", async () => {
  const version = `${appVersion()}-nightly.20261222.1`;
  const fixture = signingCheckFixture();
  await checkSigning({ RUNNER_TEMP: root, WHALESHARK_NIGHTLY_VERSION: version }, fixture.deps);
  expect(fixture.gradleCalls.map(({ args, nightly }) => [args[0], nightly])).toEqual([
    ["assembleRelease", version],
    ["assembleRelease", version],
  ]);
  expect(fixture.verifiedCalls).toHaveLength(2);
});

test("a debug build is tried with incomplete signing settings and with a keystore that is gone", () => {
  const given: NodeJS.ProcessEnv[] = [];
  const calls: string[][] = [];
  checkDebugBuilds(
    { ...env, WHALESHARK_NIGHTLY_VERSION: `${appVersion()}-nightly.20261222.1` },
    (_command, args, options) => {
      calls.push(args);
      given.push(options.env);
      return { status: 0 };
    },
  );
  expect(calls).toEqual(Array(2).fill(["assembleDebug", "--max-workers=4"]));
  const signing = given.map((each) =>
    Object.keys(each).filter((name) => /_SIGNING_|^ANDROID_/.test(name)),
  );
  expect(signing).toEqual([
    ["WHALESHARK_SIGNING_KEY_ALIAS"],
    [
      "WHALESHARK_SIGNING_KEY_ALIAS",
      "WHALESHARK_SIGNING_KEYSTORE",
      "WHALESHARK_SIGNING_STORE_PASSWORD",
      "WHALESHARK_SIGNING_KEY_PASSWORD",
    ],
  ]);
  expect(existsSync(given[1]!.WHALESHARK_SIGNING_KEYSTORE!)).toBe(false);
  expect(given.map((each) => each.WHALESHARK_NIGHTLY_VERSION)).toEqual([undefined, undefined]);
  const secrets = new Set(Object.values(env).filter((value) => value !== root));
  expect(given.flatMap(Object.values).some((value) => secrets.has(value))).toBe(false);
});

test.each([0, 1])("debug build %i shows why it failed", (failing) => {
  const summary = "The debug build failed with incomplete or unusable signing settings.";
  const check = (stderr: string) => {
    let call = 0;
    return () =>
      checkDebugBuilds(env, () => (call++ === failing ? { status: 1, stderr } : { status: 0 }));
  };
  expect(check("a broken build file")).toThrow(
    new Error(`The end of the output:\na broken build file\n\n${summary}`),
  );
  expect(check(failedGradleDownload)).toThrow(
    new Error(
      `The end of the output:\n${failedGradleDownload}\n\n${summary} A download failed. Run the job again.`,
    ),
  );
});

test("checkSigning fails when the matching certificate fails verification or wrong certificate is accepted", async () => {
  const failingMatch = signingCheckFixture();
  await expect(
    checkSigning(
      { RUNNER_TEMP: root },
      {
        ...failingMatch.deps,
        verifyApk: () => ({ status: 1, stderr: "signature error" }),
      },
    ),
  ).rejects.toThrow("The throwaway signature did not verify.");

  const acceptedWrong = signingCheckFixture();
  await expect(
    checkSigning(
      { RUNNER_TEMP: root },
      {
        ...acceptedWrong.deps,
        verifyApk: () => ({ status: 0, stderr: "" }),
      },
    ),
  ).rejects.toThrow("The verifier did not reject the wrong certificate.");
});

test.each([
  { status: 0, stderr: incompleteSigningMessage },
  { status: 2, stderr: incompleteSigningMessage },
  { status: 1, stderr: "unrelated failure" },
])(
  "checkSigning rejects unexpected incomplete-signing Gradle outcome ($status)",
  async (outcome) => {
    const fixture = signingCheckFixture();
    await expect(
      checkSigning(
        { RUNNER_TEMP: root },
        {
          ...fixture.deps,
          runGradle: (command, args, options) => {
            if (args[0] === "assembleRelease" && !args.includes(":app:testReleaseSigning")) {
              return outcome;
            }
            return fixture.deps.runGradle(command, args, options);
          },
        },
      ),
    ).rejects.toThrow("Gradle did not reject incomplete signing settings as expected.");
  },
);

const failedGradleDownload =
  "Could not GET 'https://example.org/a.jar'. Received status code 503 from server";

test("a real signed build says that a download failed, but repeats none of Gradle's output", () => {
  const values = Object.values(env).join("\n");
  expect(() =>
    buildSignedApk(env, () => ({ status: 1, stderr: `${failedGradleDownload}\n${values}` })),
  ).toThrow(
    new Error("The signed Android release build failed. A download failed. Run the job again."),
  );
});

test.each([
  { signed: true, summary: "The signed Android release build failed." },
  { signed: false, summary: "Gradle did not reject incomplete signing settings as expected." },
])("checkSigning shows why a build failed (signed: $signed)", async ({ signed, summary }) => {
  const check = (stderr: string) => {
    const fixture = signingCheckFixture();
    return checkSigning(
      { RUNNER_TEMP: root },
      {
        ...fixture.deps,
        runGradle: (command, args, options) => {
          const result = fixture.deps.runGradle(command, args, options);
          return fixture.gradleCalls.at(-1)!.hasKeystore === signed
            ? { status: 1, stderr }
            : result;
        },
        retry: { pause: async () => {}, output: { write: () => true } },
      },
    );
  };
  await expect(check("a broken build file")).rejects.toThrow(
    new Error(`The end of the output:\na broken build file\n\n${summary}`),
  );
  await expect(check(failedGradleDownload)).rejects.toThrow(
    new Error(
      `The end of the output:\n${failedGradleDownload}\n\n${summary} A download failed. Run the job again.`,
    ),
  );
});

test("checkSigning builds again after a pause when a download failed", async () => {
  const fixture = signingCheckFixture();
  const pause = vi.fn(async () => {});
  const failures = [failedGradleDownload, failedGradleDownload];
  await checkSigning(
    { RUNNER_TEMP: root },
    {
      ...fixture.deps,
      runGradle: (command, args, options) => {
        const stderr = failures.pop();
        return stderr ? { status: 1, stderr } : fixture.deps.runGradle(command, args, options);
      },
      retry: { pause, output: { write: () => true }, random: () => 0.5 },
    },
  );
  expect(pause.mock.calls).toEqual([[30_000], [60_000]]);
  expect(fixture.gradleCalls).toHaveLength(2);
  expect(fixture.verifiedCalls).toHaveLength(2);
});

test("checkSigning shows what keytool wrote to either stream", async () => {
  const fixture = signingCheckFixture();
  const keytool = () => ({
    status: 1,
    stdout: Buffer.from("keytool error: no space\n"),
    stderr: Buffer.from("a warning\n"),
  });
  await expect(checkSigning({ RUNNER_TEMP: root }, { ...fixture.deps, keytool })).rejects.toThrow(
    new Error(
      "The end of the output:\nkeytool error: no space\na warning\n\nCould not prepare the throwaway signing certificate.",
    ),
  );
});

test("checkSigning gives no real signing value to a program whose output it may show", async () => {
  const real: NodeJS.ProcessEnv = {
    ...env,
    WHALESHARK_SIGNING_STORE_PASSWORD: randomBytes(16).toString("hex"),
  };
  const { RUNNER_TEMP: _, ...signing } = real;
  const fixture = signingCheckFixture();
  const given: NodeJS.ProcessEnv[] = [];
  await checkSigning(real, {
    ...fixture.deps,
    runGradle: (command, args, options) => {
      given.push(options.env);
      return fixture.deps.runGradle(command, args, options);
    },
    keytool: (args, _cwd, keytoolEnv) => {
      given.push(keytoolEnv);
      return fixture.deps.keytool(args);
    },
    verifyApk: (apk, expected, verifyEnv) => {
      given.push(verifyEnv);
      return fixture.deps.verifyApk(apk, expected);
    },
  });
  expect(given).toHaveLength(8);
  const secrets = new Set<string | undefined>(Object.values(signing));
  expect(given.flatMap(Object.values).some((value) => secrets.has(value))).toBe(false);
});
