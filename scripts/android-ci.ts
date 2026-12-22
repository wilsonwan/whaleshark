import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout } from "node:timers/promises";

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
  release: ["assembleDebug", ":app:compileReleaseSources", ":app:lintVitalAnalyzeRelease"],
} as const;
export type AndroidJob = keyof typeof gradleTasks;

const retrySeconds = [30, 60, 120, 240];

function gradleCacheEntries(gradleHome: string) {
  const downloads = globSync(["wrapper/dists/*/*/*.zip.ok", "caches/modules-2/files-*/*/*/*/*/*"], {
    cwd: gradleHome,
  });
  const build = globSync("caches/build-cache-*/*", { cwd: gradleHome }).filter(
    (entry) => !entry.endsWith(".lock") && !entry.endsWith("/gc.properties"),
  );
  return { downloads, build };
}

function trackCaches(command: "snapshot" | "added") {
  const { RUNNER_TEMP, GITHUB_OUTPUT } = process.env;
  if (!RUNNER_TEMP || !GITHUB_OUTPUT) throw new Error("Expected RUNNER_TEMP and GITHUB_OUTPUT");
  const snapshot = join(RUNNER_TEMP, "android-caches.json");
  const current = gradleCacheEntries(join(homedir(), ".gradle"));
  if (command === "snapshot") {
    writeFileSync(snapshot, JSON.stringify(current));
    return;
  }
  const restored = JSON.parse(readFileSync(snapshot, "utf8")) as {
    downloads: string[];
    build: string[];
  };
  const restoredDownloads = new Set(restored.downloads);
  const restoredBuild = new Set(restored.build);
  const addedDownloads = current.downloads.filter((file) => !restoredDownloads.has(file));
  const addedBuild = current.build.filter((file) => !restoredBuild.has(file));
  console.log(
    `Found ${addedDownloads.length} new Gradle downloads (${current.downloads.length} total) and ${addedBuild.length} new build results (${current.build.length} total).`,
  );
  appendFileSync(
    GITHUB_OUTPUT,
    `downloads=${addedDownloads.length > 0}\nbuild=${addedBuild.length > 0}\n`,
  );
}

type Run = (
  command: string,
  args: string[],
  options: { cwd: string; stdio: ["ignore", "inherit", "pipe"] },
) => ChildProcess & { stderr: Readable };

function failedDownload(stderr: string) {
  if (
    /verification failed|verification of gradle distribution failed|compilation (?:error|failed)|lint found errors|there were failing tests/i.test(
      stderr,
    )
  )
    return false;
  if (/Plugin Repositories \(could not resolve plugin artifact/i.test(stderr)) return true;
  const download =
    /could not (?:GET|HEAD|download|get resource)|downloading from https?:|for URL: https?:/i;
  const transient =
    /(?:status code|HTTP response code:) (?:408|429|5\d\d)\b|connection (?:refused|reset)|timed? out|\btimeout\b|SocketTimeoutException/i;
  return download.test(stderr) && transient.test(stderr);
}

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
