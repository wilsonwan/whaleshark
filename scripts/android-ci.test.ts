import { readFileSync } from "node:fs";
import { expect, test, vi } from "vite-plus/test";
import { runAndroidChecks } from "./android-ci.ts";

test("only the Android check caches the wrapper distribution and dependency downloads", () => {
  const ci = readFileSync(".github/workflows/check.yml", "utf8");
  const job = ci.split("\n  android:\n")[1].split("\n  gate:")[0];
  expect(job).toMatch(
    /check-gradle-wrapper\.ts[\s\S]*actions\/cache@[a-f0-9]{40}[\s\S]*android-ci\.ts/,
  );
  const paths = job.split("path: |")[1].split("key:")[0].trim().split(/\s+/);
  expect(paths).toEqual([
    "~/.gradle/wrapper/dists",
    "!~/.gradle/wrapper/dists/**/*.lck",
    "~/.gradle/caches/modules-2/files-*",
    "~/.gradle/caches/modules-2/metadata-*",
  ]);
  const release = readFileSync(".github/workflows/android-release.yml", "utf8");
  expect(release).not.toMatch(/actions\/cache|android-ci\.ts/);
});

function build(...failures: string[]) {
  const run = vi.fn(() => {
    const stderr = failures.shift();
    return stderr ? { status: 1, stderr } : { status: 0, stderr: "" };
  });
  const pause = vi.fn(async () => {});
  const log = vi.fn();
  return { run, pause, log, start: () => runAndroidChecks(run, pause, log) };
}

const rateLimit = `Execution failed for task ':app:generateDebugUnitTestLintModel'.
> Could not resolve all files for configuration ':app:debugUnitTestRuntimeClasspath'.
   > Could not download library.jar
      > Could not GET 'https://example.org/library.jar'.
         > Received status code 429 from server: Too Many Requests`;

test("the Android checks retry a rate-limited download and report both attempts", async () => {
  const { run, pause, log, start } = build(rateLimit);
  expect(await start()).toBe(0);
  expect(run).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenCalledWith(
    "./gradlew",
    ["check", "assembleDebug", "assembleRelease", "--no-build-cache", "--info"],
    expect.objectContaining({ cwd: "apps/android" }),
  );
  expect(pause).toHaveBeenCalledExactlyOnceWith(10_000);
  expect(log).toHaveBeenCalledWith(expect.stringContaining("attempt 2"));
  expect(log).toHaveBeenCalledWith(rateLimit);
});

test("three failed downloads report each error and stop after two pauses", async () => {
  const failures = [
    "Could not GET 'https://example.org/a'. Connection refused",
    "Could not HEAD 'https://example.org/b'. Read timed out",
    "Could not download c.jar. Received status code 503 from server: Service Unavailable",
  ];
  const { run, pause, log, start } = build(...failures);
  expect(await start()).toBe(1);
  expect(run).toHaveBeenCalledTimes(3);
  expect(pause.mock.calls).toEqual([[10_000], [20_000]]);
  for (const failure of failures) expect(log).toHaveBeenCalledWith(failure);
});

test.each([
  "Plugin Repositories (could not resolve plugin artifact 'org.example:plugin:1')",
  "Downloading from https://services.gradle.org/distributions/gradle-bin.zip failed: timeout",
  "java.io.IOException: Server returned HTTP response code: 502 for URL: https://example.org/gradle.zip",
])("retries a failed plugin or wrapper download: %s", async (failure) => {
  const { run, start } = build(failure);
  expect(await start()).toBe(0);
  expect(run).toHaveBeenCalledTimes(2);
});

test.each([
  "Compilation error. See log for more details",
  "Lint found errors in the project",
  "There were failing tests. Connection refused",
  "Could not GET 'https://example.org/a'. Received status code 404 from server: Not Found",
  "Dependency verification failed for configuration ':app:releaseRuntimeClasspath'",
  "Verification of Gradle distribution failed!",
  "Could not resolve all files for configuration ':app:compileClasspath'.",
  rateLimit + "\nDependency verification failed for configuration ':app:debugRuntimeClasspath'",
  rateLimit + "\nThere were failing tests.",
  rateLimit + "\nCompilation failed",
  rateLimit + "\nLint found errors in the project",
  rateLimit + "\nVerification of Gradle distribution failed!",
])("fails immediately on %s", async (failure) => {
  const { run, pause, log, start } = build(failure);
  expect(await start()).toBe(1);
  expect(run).toHaveBeenCalledTimes(1);
  expect(pause).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith(failure);
});
