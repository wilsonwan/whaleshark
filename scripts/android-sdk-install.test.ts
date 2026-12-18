import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import {
  callTimeoutMs,
  installAndroidSdk,
  outputLimit,
  versionsLimit,
  type SpawnLike,
  type SpawnOptions,
} from "./android-sdk-install.ts";

const toml = `[versions]
android-compileSdk = "37.1"
android-buildTools = "36.0.0"
kotlin = "2.5.0"

[libraries]
android-compileSdk = { module = "x:y" }
`;
const packages = ["platforms;android-37.1", "build-tools;36.0.0", "platform-tools"];
const listing = [
  "Installed packages:",
  "  Path                   | Version | Description | Location",
  "  build-tools;36.0.0     | 36.0.0  | Build-Tools 36 | build-tools/36.0.0",
  "  platform-tools         | 37.0.0  | Platform-Tools | platform-tools",
  "  platforms;android-37.1 | 1       | Android SDK Platform 37.1 | platforms/android-37.1",
  "  emulator               | 36.1.9  | Emulator | emulator",
  "",
].join("\n");

let root: string;
let versionsPath: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-sdk-"));
  versionsPath = join(root, "libs.versions.toml");
  writeFileSync(versionsPath, toml);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

interface Call {
  command: string;
  args: string[];
  options: SpawnOptions;
}
function fakeSdkmanager(overrides: Partial<Record<string, ReturnType<SpawnLike>>> = {}) {
  const calls: Call[] = [];
  const spawn: SpawnLike = (command, args, options) => {
    calls.push({ command, args, options });
    const verb = args.find((arg) => arg.startsWith("--") && !arg.startsWith("--sdk_root"))!;
    return (
      overrides[verb] ?? {
        status: 0,
        stdout: verb === "--list_installed" ? listing : "",
        stderr: "",
      }
    );
  };
  return { calls, spawn };
}
const env = { ANDROID_HOME: "/sdk", PATH: "/bin" };

test("it accepts licences, installs exactly the three packages and returns what is installed", () => {
  const { calls, spawn } = fakeSdkmanager();
  const installed = installAndroidSdk({ env, versionsPath, spawn });
  expect(calls.map((call) => call.args)).toEqual([
    ["--licenses"],
    ["--install", ...packages],
    ["--list_installed"],
  ]);
  expect(calls[0]!.command).toBe(join("/sdk", "cmdline-tools", "latest", "bin", "sdkmanager"));
  expect(calls[0]!.options.input).toMatch(/^(y\n)+$/);
  expect(installed.map((line) => line.split("|")[0]!.trim())).toEqual([
    "build-tools;36.0.0",
    "platform-tools",
    "platforms;android-37.1",
  ]);
});

test("it reads the listing of the sdkmanager that ships as the Android CLI", () => {
  const cliListing = [
    "Installed packages:",
    "  build-tools/36.0.0          36.0.0      Android SDK Build-Tools 36",
    "  platform-tools              37.0.3      Android SDK Platform-Tools",
    "  platforms/android-37.0      2.0.0       Android SDK Platform 37.0",
    "  platforms/android-37.1      1.0.0       Android SDK Platform 37.1",
    "",
  ].join("\n");
  const { spawn } = fakeSdkmanager({
    "--list_installed": { status: 0, stdout: cliListing, stderr: "" },
  });
  expect(installAndroidSdk({ env, versionsPath, spawn })).toEqual([
    "build-tools/36.0.0          36.0.0      Android SDK Build-Tools 36",
    "platform-tools              37.0.3      Android SDK Platform-Tools",
    "platforms/android-37.1      1.0.0       Android SDK Platform 37.1",
  ]);
});

test("every call is bounded in time and output, and gets the environment", () => {
  const { calls, spawn } = fakeSdkmanager();
  installAndroidSdk({ env, versionsPath, spawn });
  for (const call of calls) {
    expect(call.options).toMatchObject({ timeout: callTimeoutMs, maxBuffer: outputLimit, env });
  }
});

test("the sdk root option reaches every call", () => {
  const { calls, spawn } = fakeSdkmanager();
  installAndroidSdk({ env, versionsPath, spawn, sdkRoot: "/try" });
  expect(calls.every((call) => call.args[0] === "--sdk_root=/try")).toBe(true);
});

test("an unset ANDROID_HOME fails before anything runs", () => {
  const { calls, spawn } = fakeSdkmanager();
  expect(() => installAndroidSdk({ env: {}, versionsPath, spawn })).toThrow(/ANDROID_HOME/);
  expect(calls).toEqual([]);
});

test("versions come from the [versions] table only", () => {
  writeFileSync(
    versionsPath,
    toml.replace('[versions]\nandroid-compileSdk = "37.1"', "[versions]\n"),
  );
  expect(() => installAndroidSdk({ env, versionsPath, spawn: fakeSdkmanager().spawn })).toThrow(
    /android-compileSdk is undefined/,
  );
});

test.each([
  ['android-compileSdk = "37.1"', 'android-compileSdk = "37.1; rm"', /android-compileSdk/],
  ['android-compileSdk = "37.1"', 'android-compileSdk = "37"', /android-compileSdk/],
  ['android-buildTools = "36.0.0"', 'android-buildTools = "36;x"', /android-buildTools/],
  ['android-buildTools = "36.0.0"', 'android-buildTools = "36"', /android-buildTools/],
])("a bad version %s is refused before anything runs", (from, to, message) => {
  writeFileSync(versionsPath, toml.replace(from, to));
  const { calls, spawn } = fakeSdkmanager();
  expect(() => installAndroidSdk({ env, versionsPath, spawn })).toThrow(message);
  expect(calls).toEqual([]);
});

test.each([
  [
    "a non-zero exit",
    { status: 1, stdout: "", stderr: "licence refused" },
    /exit code 1[\s\S]*licence refused/,
  ],
  [
    "a timeout",
    { status: null, stdout: "", stderr: "", error: new Error("spawnSync ETIMEDOUT") },
    /ETIMEDOUT/,
  ],
  [
    "too much output",
    { status: null, stdout: "", stderr: "", error: new Error("spawnSync ENOBUFS") },
    /ENOBUFS/,
  ],
])("%s fails", (_name, result, message) => {
  const { spawn } = fakeSdkmanager({ "--install": result });
  expect(() => installAndroidSdk({ env, versionsPath, spawn })).toThrow(message);
});

test("a package missing from the installed list fails", () => {
  const { spawn } = fakeSdkmanager({
    "--list_installed": {
      status: 0,
      stdout: listing.replace("platform-tools ", "platform-tool2 "),
      stderr: "",
    },
  });
  expect(() => installAndroidSdk({ env, versionsPath, spawn })).toThrow(
    /platform-tools is not installed/,
  );
});

test("a versions file over its limit fails", () => {
  writeFileSync(versionsPath, "#".repeat(versionsLimit + 1));
  expect(() => installAndroidSdk({ env, versionsPath, spawn: fakeSdkmanager().spawn })).toThrow(
    /larger than/,
  );
});
