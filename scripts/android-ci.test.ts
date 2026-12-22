import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Writable } from "node:stream";
import { expect, test, vi } from "vite-plus/test";
import { runAndroidChecks } from "./android-ci.ts";

test("the Android check caches downloads, Gradle build cache and transforms while a real release stays uncached", () => {
  const ci = readFileSync(".github/workflows/check.yml", "utf8");
  const job = ci.split("\n  android:\n")[1].split("\n  release-dry-run:")[0];
  const restores = job.split("actions/cache/restore@");
  expect(restores).toHaveLength(3);
  const [before, downloadsRestore, buildAndAfter] = restores;
  const saves = buildAndAfter.split("actions/cache/save@");
  expect(saves).toHaveLength(3);
  const [checks, downloadsSave, buildSave] = saves;
  expect(before).toContain("check-gradle-wrapper.ts");
  const sha = downloadsRestore.slice(0, 40);
  expect(sha).toMatch(/^[a-f0-9]{40}$/);
  expect(buildAndAfter.slice(0, 40)).toBe(sha);
  expect(downloadsSave.slice(0, 40)).toBe(sha);
  expect(buildSave.slice(0, 40)).toBe(sha);
  expect(checks).toMatch(
    /android-ci\.ts snapshot[\s\S]*android-ci\.ts\n[\s\S]*android-release\.ts check[\s\S]*android-ci\.ts downloads\n +if: always\(\) && steps.snapshot.outcome == 'success'/,
  );
  const saveDownloadsStep = downloadsSave.split("\n      - ")[0];
  expect(saveDownloadsStep).toContain("if: always() && steps.downloads.outputs.changed == 'true'");
  expect(saveDownloadsStep).toContain("continue-on-error: true");
  expect(saveDownloadsStep).toContain("path: *android-downloads");
  expect(saveDownloadsStep).toContain(
    "key: ${{ steps.gradle.outputs.cache-primary-key }}${{ github.run_id }}-${{ github.run_attempt }}",
  );
  const saveBuildStep = buildSave.split("\n      - ")[0];
  expect(saveBuildStep).toContain(
    "if: always() && steps.downloads.outputs.build_changed == 'true'",
  );
  expect(saveBuildStep).toContain("continue-on-error: true");
  expect(saveBuildStep).toContain("path: *android-build");
  expect(saveBuildStep).toContain(
    "key: ${{ steps.gradle-build.outputs.cache-primary-key }}${{ github.run_id }}-${{ github.run_attempt }}",
  );
  const downloadPaths = downloadsRestore
    .split("path: &android-downloads |")[1]
    .split("key:")[0]
    .trim()
    .split(/\s+/);
  expect(downloadPaths).toEqual([
    "~/.gradle/wrapper/dists",
    "!~/.gradle/wrapper/dists/**/*.lck",
    "~/.gradle/caches/modules-2/files-*",
    "~/.gradle/caches/modules-2/metadata-*",
  ]);
  const buildPaths = checks.split("path: &android-build |")[1].split("key:")[0].trim().split(/\s+/);
  expect(buildPaths).toEqual([
    "~/.gradle/caches/build-cache-*",
    "!~/.gradle/caches/build-cache-*/*.lock",
    "!~/.gradle/caches/build-cache-*/gc.properties",
    "~/.gradle/caches/*/transforms",
    "!~/.gradle/caches/*/transforms/**/*.lock",
    "!~/.gradle/caches/*/transforms/**/gc.properties",
  ]);
  const gradleProps = readFileSync("apps/android/gradle.properties", "utf8");
  expect(gradleProps).toContain("org.gradle.parallel=true");
  expect(gradleProps).toContain("org.gradle.caching=true");
  const appBuild = readFileSync("apps/android/app/build.gradle.kts", "utf8");
  const testBlock = appBuild.split("tasks.withType<Test>().configureEach {")[1]!.split("\n}\n")[0]!;
  for (const token of [
    '"**/*.kt"',
    '"**/*.kts"',
    '"**/lint.xml"',
    '"gradle/libs.versions.toml"',
    '"gradle/verification-metadata.xml"',
    '"gradle.properties"',
    "PathSensitivity.RELATIVE",
  ]) {
    expect(testBlock).toContain(token);
  }
  const release = readFileSync(".github/workflows/android-release.yml", "utf8");
  expect(release).not.toMatch(/actions\/cache|android-ci\.ts/);
});

test("save only new distributions, artifacts and build/transform cache entries", ({
  onTestFinished,
}) => {
  const home = mkdtempSync(join(tmpdir(), "android-cache-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const output = join(home, "output");
  function step(command: string) {
    writeFileSync(output, "");
    execFileSync(process.execPath, [resolve("scripts/android-ci.ts"), command], {
      cwd: home,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        RUNNER_TEMP: home,
        GITHUB_OUTPUT: output,
      },
    });
    return readFileSync(output, "utf8").trim();
  }
  function add(path: string) {
    const file = join(home, ".gradle", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "download");
    return file;
  }
  step("snapshot");
  add("wrapper/dists/gradle-bin/hash/gradle-bin.zip.lck");
  add("caches/modules-2/metadata-1/index.bin");
  add("caches/build-cache-1/build-cache-1.lock");
  add("caches/build-cache-1/gc.properties");
  add("caches/9.9.3/transforms/.internal/gc.properties");
  expect(step("downloads")).toBe("changed=false\nbuild_changed=false");
  add("wrapper/dists/gradle-bin/hash/gradle-bin.zip.ok");
  expect(step("downloads")).toBe("changed=true\nbuild_changed=false");
  const restored = add("caches/modules-2/files-2.1/group/name/1/hash/name.pom");
  const cachedEntry = add("caches/build-cache-1/0024523b4bb60e6da4b7902fc459f31b");
  step("snapshot");
  expect(step("downloads")).toBe("changed=false\nbuild_changed=false");
  rmSync(restored);
  rmSync(cachedEntry);
  expect(step("downloads")).toBe("changed=false\nbuild_changed=false");
  add("caches/modules-2/files-2.1/group/name/1/hash/name.jar");
  expect(step("downloads")).toBe("changed=true\nbuild_changed=false");
  step("snapshot");
  add("caches/build-cache-1/2ef22cd9d316ab3174adccfd82c8f157");
  expect(step("downloads")).toBe("changed=false\nbuild_changed=true");
  step("snapshot");
  add("caches/9.9.3/transforms/534ac702d785e17553b202348831ff1e/transformed/classes.jar");
  expect(step("downloads")).toBe("changed=false\nbuild_changed=true");
});

function standIn(stderr: string, status: number) {
  const child = spawn(
    process.execPath,
    ["-e", `process.stdin.pipe(process.stderr); process.exitCode = ${status}`],
    { stdio: ["pipe", "inherit", "pipe"] },
  );
  child.stdin.end(stderr);
  return child;
}

function build(...failures: string[]) {
  const run = vi.fn(() => {
    const stderr = failures.shift() ?? "";
    return standIn(stderr, stderr ? 1 : 0);
  });
  const pause = vi.fn(async () => {});
  let log = "";
  const output = new Writable({
    write(chunk, _encoding, done) {
      log += chunk.toString();
      done();
    },
  });
  return {
    run,
    pause,
    log: () => log,
    start: (random = () => 0.5) => runAndroidChecks(run, pause, output, random),
  };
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
    ["check", "assembleDebug", "--info"],
    expect.objectContaining({ cwd: "apps/android" }),
  );
  expect(pause).toHaveBeenCalledExactlyOnceWith(30_000);
  expect(log()).toContain("attempt 2");
  expect(log()).toContain(rateLimit);
});

const noise = "x".repeat(2 * 1024 * 1024);

test.each([0, 2])(
  "large error output preserves exit status %i and the full log",
  async (status) => {
    const { run, log, start } = build();
    run.mockImplementationOnce(() => standIn(noise + "end", status));
    expect(await start()).toBe(status);
    expect(log()).toContain(noise + "end");
    expect(run).toHaveBeenCalledTimes(1);
  },
);

test("a download error at the end of a large log still triggers a retry", async () => {
  const { run, log, start } = build(noise + rateLimit);
  expect(await start()).toBe(0);
  expect(log()).toContain(rateLimit);
  expect(run).toHaveBeenCalledTimes(2);
});

test("a download error before the last 65,536 characters is logged but cannot trigger a retry", async () => {
  const { run, log, start } = build(rateLimit + "x".repeat(64 * 1024));
  expect(await start()).toBe(1);
  expect(log()).toContain(rateLimit);
  expect(run).toHaveBeenCalledTimes(1);
});

test("four rate limits then success report all attempts and the varied pauses", async () => {
  const { run, pause, log, start } = build(rateLimit, rateLimit, rateLimit, rateLimit);
  const random = vi
    .fn()
    .mockReturnValueOnce(0)
    .mockReturnValueOnce(0.75)
    .mockReturnValueOnce(0.25)
    .mockReturnValueOnce(0.9999);
  expect(await start(random)).toBe(0);
  expect(run).toHaveBeenCalledTimes(5);
  expect(pause.mock.calls).toEqual([[27_000], [63_000], [114_000], [264_000]]);
  for (const seconds of [27, 63, 114, 264]) expect(log()).toContain(`Retrying in ${seconds}s`);
  for (let attempt = 1; attempt <= 5; attempt++) expect(log()).toContain(`attempt ${attempt} of 5`);
});

test("five failed downloads report each error and stop after four pauses", async () => {
  const failures = [
    "Could not GET 'https://example.org/a'. Connection refused",
    "Could not HEAD 'https://example.org/b'. Read timed out",
    "Could not download c.jar. Received status code 503 from server: Service Unavailable",
    rateLimit,
    "Could not download e.jar. Connection reset",
  ];
  const { run, pause, log, start } = build(...failures);
  expect(await start()).toBe(1);
  expect(run).toHaveBeenCalledTimes(5);
  expect(pause.mock.calls).toEqual([[30_000], [60_000], [120_000], [240_000]]);
  for (const failure of failures) expect(log()).toContain(failure);
});

test("a verification failure after a rate limit ends the retries", async () => {
  const { run, pause, start } = build(rateLimit, "Dependency verification failed");
  expect(await start()).toBe(1);
  expect(run).toHaveBeenCalledTimes(2);
  expect(pause).toHaveBeenCalledTimes(1);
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
  expect(log()).toContain(failure);
});
