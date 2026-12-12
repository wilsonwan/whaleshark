import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { readBounded } from "./android-bounded-read.ts";

export const versionsLimit = 64 * 1024;
export const outputLimit = 1024 * 1024;
export const callTimeoutMs = 10 * 60 * 1000;
/** `sdkmanager --licenses` asks once per licence, and the SDK has fewer than this. */
const answers = "y\n".repeat(100);

export interface SpawnOptions {
  input: string;
  timeout: number;
  maxBuffer: number;
  env: NodeJS.ProcessEnv;
  encoding: "utf8";
}
export interface SpawnResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}
export type SpawnLike = (command: string, args: string[], options: SpawnOptions) => SpawnResult;

export interface SdkInstall {
  env: NodeJS.ProcessEnv;
  versionsPath: string;
  spawn?: SpawnLike;
  /** Passed to every sdkmanager call as `--sdk_root`. */
  sdkRoot?: string;
}

/**
 * Installs the SDK packages the build needs and returns their `--list_installed` lines. Throws when
 * ANDROID_HOME is unset, a call fails, or a package is missing afterwards.
 */
export function installAndroidSdk(install: SdkInstall): string[] {
  const home = install.env.ANDROID_HOME;
  if (!home) throw new Error("ANDROID_HOME is not set, so there is no SDK to install into");
  const versions = readVersions(readBounded(install.versionsPath, versionsLimit).toString());
  const compileSdk = versions.get("android-compileSdk");
  const buildTools = versions.get("android-buildTools");
  if (!/^\d+\.\d+$/.test(compileSdk ?? "")) throw new Error(`android-compileSdk is ${compileSdk}`);
  if (!/^\d+\.\d+\.\d+(?:-rc\d+)?$/.test(buildTools ?? "")) {
    throw new Error(`android-buildTools is ${buildTools}`);
  }
  const packages = [
    `platforms;android-${compileSdk}`,
    `build-tools;${buildTools}`,
    "platform-tools",
  ];

  const sdkmanager = join(home, "cmdline-tools", "latest", "bin", "sdkmanager");
  const spawn = install.spawn ?? (spawnSync as SpawnLike);
  const run = (args: string[]) => {
    const root = install.sdkRoot ? [`--sdk_root=${install.sdkRoot}`] : [];
    const result = spawn(sdkmanager, [...root, ...args], {
      input: answers,
      timeout: callTimeoutMs,
      maxBuffer: outputLimit,
      env: install.env,
      encoding: "utf8",
    });
    if (result.error || result.status !== 0) {
      const reason = result.error?.message ?? `exit code ${result.status}`;
      throw new Error(
        `${sdkmanager} ${args.join(" ")} failed: ${reason}\n${result.stderr.slice(-2048)}`,
      );
    }
    return result.stdout;
  };

  run(["--licenses"]);
  run(["--install", ...packages]);
  const installed = run(["--list_installed"])
    .split("\n")
    .filter((line) => packages.includes(packageName(line)));
  for (const name of packages) {
    if (!installed.some((line) => packageName(line) === name)) {
      throw new Error(`${name} is not installed after the install`);
    }
  }
  return installed.map((line) => line.trim());
}

/**
 * The package in a `--list_installed` line. The sdkmanager that ships as the Android CLI prints
 * `platforms/android-37.1   1.0.0 ...`, the older one `platforms;android-37.1 | 1 | ...`.
 */
function packageName(line: string) {
  return line.trim().split(/[\s|]/)[0]!.replaceAll("/", ";");
}

export function readVersions(toml: string): Map<string, string> {
  const versions = new Map<string, string>();
  let inVersions = false;
  for (const line of toml.split(/\r?\n/)) {
    const table = /^\s*\[([^\]]*)\]/.exec(line);
    if (table) inVersions = table[1]!.trim() === "versions";
    const entry = /^\s*([A-Za-z0-9_.-]+)\s*=\s*"([^"]*)"/.exec(line);
    if (inVersions && entry) versions.set(entry[1]!, entry[2]!);
  }
  return versions;
}
