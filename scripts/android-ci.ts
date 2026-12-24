import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  globSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout } from "node:timers/promises";
import { failedDownload } from "./step-failure.ts";

const diagnosticCharacters = 64 * 1024;
const appTests = ":app:testDebugUnitTest";

export const gradleTasks = {
  "tests-1": [appTests, "-Pwhaleshark.appTestPart=1"],
  "tests-2": [appTests, "-Pwhaleshark.appTestPart=2"],
  lint: [
    "check",
    "assembleDebug",
    ":app:downloadTestAndReleaseLibraries",
    "--exclude-task",
    appTests,
  ],
  release: [":app:compileReleaseSources", ":app:lintVitalAnalyzeRelease"],
} as const;
export type AndroidJob = keyof typeof gradleTasks;

const retrySeconds = [30, 60, 120, 240];

/** Gradle keeps a compiled build script in a folder of its own, and reads this file of it at every use. */
const scriptMetadata = "metadata.bin";

function gradleCacheEntries(gradleHome: string) {
  const downloads = globSync(["wrapper/dists/*/*/*.zip.ok", "caches/modules-2/files-*/*/*/*/*/*"], {
    cwd: gradleHome,
  });
  const results = globSync("caches/build-cache-*/*", { cwd: gradleHome }).filter(
    (entry) => !entry.endsWith(".lock") && !entry.endsWith("/gc.properties"),
  );
  const scripts = globSync(`caches/*/kotlin-dsl/{accessors,scripts}/*/${scriptMetadata}`, {
    cwd: gradleHome,
  });
  return { downloads, build: [...results, ...scripts] };
}

/**
 * Gradle leaves a build result that it uses unchanged, so only the read time tells. Linux moves a
 * read time forward when it is before the write time, also on a disk mounted with `relatime`.
 */
function forgetReads(files: readonly string[]) {
  for (const file of files) utimesSync(file, 0, statSync(file).mtime);
}

function neverRead(file: string) {
  return statSync(file).atimeMs === 0;
}

function removeUnused(restored: readonly string[]) {
  const unused = restored.filter(neverRead);
  if (unused.length === restored.length) return 0;
  for (const file of unused)
    rmSync(basename(file) === scriptMetadata ? dirname(file) : file, { recursive: true });
  return unused.length;
}

const isMain = (env: NodeJS.ProcessEnv) =>
  env.GITHUB_EVENT_NAME === "push" && env.GITHUB_REF === "refs/heads/main";

/** GitHub drops the oldest caches past 10 GB for all branches, and every branch reads those of `main`. */
function trackCaches(command: "snapshot" | "added") {
  const { RUNNER_TEMP, GITHUB_OUTPUT, JOB_STATUS } = process.env;
  if (!RUNNER_TEMP || !GITHUB_OUTPUT) throw new Error("Expected RUNNER_TEMP and GITHUB_OUTPUT");
  const snapshot = join(RUNNER_TEMP, "android-caches.json");
  const gradleHome = join(homedir(), ".gradle");
  const inHome = (entries: readonly string[]) => entries.map((entry) => join(gradleHome, entry));
  const current = gradleCacheEntries(gradleHome);
  if (command === "snapshot") {
    writeFileSync(snapshot, JSON.stringify(current));
    forgetReads(inHome(current.build));
    return;
  }
  const restored = JSON.parse(readFileSync(snapshot, "utf8")) as {
    downloads: string[];
    build: string[];
  };
  const restoredDownloads = new Set(restored.downloads);
  const restoredBuild = new Set(restored.build);
  const currentBuild = new Set(current.build);
  const addedDownloads = current.downloads.filter((file) => !restoredDownloads.has(file));
  const addedBuild = current.build.filter((file) => !restoredBuild.has(file));
  const keep = isMain(process.env);
  const stillThere = restored.build.filter((file) => currentBuild.has(file));
  const removed = keep && JOB_STATUS === "success" ? removeUnused(inHome(stillThere)) : 0;
  console.log(
    `Found ${addedDownloads.length} new Gradle downloads (${current.downloads.length} total) and ${addedBuild.length} new build results (${current.build.length} total). Removed ${removed} that no build used.`,
  );
  appendFileSync(
    GITHUB_OUTPUT,
    `downloads=${keep && addedDownloads.length > 0}\nbuild=${keep && addedBuild.length > 0}\n`,
  );
}

type Run = (
  command: string,
  args: string[],
  options: { cwd: string; stdio: ["ignore", "inherit", "pipe"] },
) => ChildProcess & { stderr: Readable };

export async function runAndroidChecks(
  job: AndroidJob,
  run: Run = spawn,
  pause: (ms: number) => Promise<void> = setTimeout,
  output: Writable = process.stderr,
  random: () => number = Math.random,
) {
  for (let attempt = 1; ; attempt++) {
    output.write(`Gradle attempt ${attempt} of ${retrySeconds.length + 1}\n`);
    const child = run("./gradlew", [...gradleTasks[job], "--info"], {
      cwd: "apps/android",
      stdio: ["ignore", "inherit", "pipe"],
    });
    let tail = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      tail = (tail + chunk).slice(-diagnosticCharacters);
    });
    child.stderr.pipe(output, { end: false });
    await once(child, "close");
    const delay = retrySeconds[attempt - 1];
    if (child.exitCode !== 1 || delay === undefined || !failedDownload(tail))
      return child.exitCode ?? 1;
    const seconds = Math.round(delay * (0.9 + random() * 0.2));
    output.write(`\nRetrying in ${seconds}s\n`);
    await pause(seconds * 1000);
  }
}

if (import.meta.main) {
  const command = process.argv[2];
  if (command === "snapshot" || command === "added") trackCaches(command);
  else if (command !== undefined && Object.hasOwn(gradleTasks, command))
    process.exitCode = await runAndroidChecks(command as AndroidJob);
  else throw new Error(`Expected snapshot, added, ${Object.keys(gradleTasks).join(", ")}.`);
}
