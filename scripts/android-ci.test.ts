import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Writable } from "node:stream";
import { expect, test, vi } from "vite-plus/test";
import { releaseLint, gradleTasks, runAndroidChecks, type AndroidJob } from "./android-ci.ts";
import { load } from "./repository-yaml.ts";

type Step = {
  id?: string;
  uses?: string;
  run?: string;
  if?: string;
  "continue-on-error"?: boolean;
  with?: Record<string, string>;
};
const readYaml = (path: string) => load(readFileSync(path, "utf8"));
const { jobs } = readYaml(".github/workflows/check.yml") as {
  jobs: Record<string, { if?: string; steps?: Step[] }>;
};
const prepare = readYaml(".github/actions/android/action.yml") as {
  outputs: Record<string, { value: string }>;
  runs: { steps: Step[] };
};
const androidJobs = [...(Object.keys(gradleTasks) as AndroidJob[]), "release"];
const lines = (text = "") => text.trim().split("\n");
const runs = "${{ github.run_id }}-${{ github.run_attempt }}";

const cachePaths = {
  downloads: [
    "~/.gradle/wrapper/dists",
    "!~/.gradle/wrapper/dists/**/*.lck",
    "~/.gradle/caches/modules-2/files-*",
    "~/.gradle/caches/modules-2/metadata-*",
  ],
  libraries: [
    "~/.gradle/caches/*/transforms",
    "!~/.gradle/caches/*/transforms/**/*.lock",
    "!~/.gradle/caches/*/transforms/**/gc.properties",
  ],
  build: [
    "~/.gradle/caches/build-cache-*",
    "!~/.gradle/caches/build-cache-*/*.lock",
    "!~/.gradle/caches/build-cache-*/gc.properties",
    "~/.gradle/caches/*/kotlin-dsl/accessors",
    "~/.gradle/caches/*/kotlin-dsl/scripts",
    "!~/.gradle/caches/*/kotlin-dsl/**/*.lock",
    "!~/.gradle/caches/*/kotlin-dsl/**/gc.properties",
  ],
};

test("every Android job restores the downloads, the libraries and its own build results", () => {
  const { steps } = prepare.runs;
  const restores = steps.filter(({ uses }) => uses?.startsWith("actions/cache"));
  expect(restores.map(({ id }) => id)).toEqual(Object.keys(cachePaths));
  for (const step of restores) {
    expect(step.uses).toMatch(/^actions\/cache\/restore@[a-f0-9]{40}$/);
    expect(step["continue-on-error"]).toBe(true);
    expect(lines(step.with!.path)).toEqual(cachePaths[step.id as keyof typeof cachePaths]);
    expect(step.with!.key.startsWith(step.with!["restore-keys"])).toBe(true);
  }
  const prefixes = restores.map((step) => step.with!["restore-keys"]);
  expect(prefixes).toEqual([
    "android-${{ runner.os }}-${{ runner.arch }}-",
    "android-libraries-${{ runner.os }}-${{ runner.arch }}-",
    "android-build-${{ inputs.build-cache }}-${{ runner.os }}-${{ runner.arch }}-",
  ]);
  const wrapperCheck = steps.findIndex(({ run }) => run?.includes("check-gradle-wrapper.ts"));
  expect(wrapperCheck).toBeGreaterThan(-1);
  expect(wrapperCheck).toBeLessThan(steps.indexOf(restores[0]!));
  expect(prepare.outputs).toMatchObject({
    "downloads-key": { value: "${{ steps.downloads.outputs.cache-primary-key }}" },
    "libraries-key": { value: "${{ steps.libraries.outputs.cache-primary-key }}" },
    "libraries-hit": { value: "${{ steps.libraries.outputs.cache-hit }}" },
    "build-key": { value: "${{ steps.build.outputs.cache-primary-key }}" },
  });
});

test("each Android job saves its own build results, and only the lint job saves what all share", () => {
  for (const name of androidJobs) {
    const { if: condition, steps = [] } = jobs[`android-${name}`]!;
    expect(condition).toBe(
      `needs.changes.outputs.${name === "release" ? "android_release" : "android"} == 'true'`,
    );
    expect(steps.find(({ id }) => id === "android")).toMatchObject({
      uses: "./.github/actions/android",
      with: { "build-cache": name },
    });
    const commands = steps.flatMap(({ run }) => run ?? []);
    expect(commands[0]).toBe("node scripts/android-ci.ts snapshot");
    expect(commands[1]).toBe(
      name === "release"
        ? "node scripts/android-release.ts check"
        : `node scripts/android-ci.ts ${name}`,
    );
    expect(commands.at(-1)).toBe("node scripts/android-ci.ts added");
    expect(steps.find(({ id }) => id === "added")!.if).toBe(
      "always() && steps.snapshot.outcome == 'success'",
    );
    const saves = steps
      .filter(({ uses }) => uses?.startsWith("actions/cache"))
      .map((step) => {
        expect(step.uses).toMatch(/^actions\/cache\/save@[a-f0-9]{40}$/);
        expect(step["continue-on-error"]).toBe(true);
        return { if: step.if, path: lines(step.with!.path), key: step.with!.key };
      });
    const build = {
      if: "always() && steps.added.outputs.build == 'true'",
      path: cachePaths.build,
      key: "${{ steps.android.outputs.build-key }}" + runs,
    };
    const shared = [
      {
        if: "always() && steps.added.outputs.downloads == 'true'",
        path: cachePaths.downloads,
        key: "${{ steps.android.outputs.downloads-key }}" + runs,
      },
      {
        if: "steps.android.outputs.libraries-hit != 'true'",
        path: cachePaths.libraries,
        key: "${{ steps.android.outputs.libraries-key }}",
      },
    ];
    expect(saves).toEqual(name === "lint" ? [...shared, build] : [build]);
  }
});

test("the phone jobs together run every check, and a check that one leaves out runs in another", () => {
  const appTests = ":app:testDebugUnitTest";
  const appBuild = readFileSync("apps/android/app/build.gradle.kts", "utf8");
  const parts = Number(/^val appTestParts = (\d+)$/m.exec(appBuild)![1]);
  const testJobs = Object.entries(gradleTasks).filter(([job]) => job.startsWith("tests-"));
  expect(testJobs).toEqual(
    Array.from({ length: parts }, (_, index) => [
      `tests-${index + 1}`,
      [appTests, `-Pwhaleshark.appTestPart=${index + 1}`],
    ]),
  );
  const { parts: checks, lint } = gradleTasks;
  const leftOut = checks.filter((_, index) => checks[index - 1] === "--exclude-task");
  expect(checks).toEqual([
    "check",
    releaseLint,
    ...leftOut.flatMap((task) => ["--exclude-task", task]),
  ]);
  expect(leftOut).toEqual(["lint", "ktfmtCheck", appTests]);
  expect(lint).toEqual([
    ...leftOut.filter((task) => task !== appTests),
    ":app:downloadTestAndReleaseLibraries",
  ]);
});

test("the job that builds the debug app also tries that build with unusable signing settings", () => {
  const debugChecks = Object.entries(jobs).flatMap(([name, { steps = [] }]) => {
    const commands = steps.flatMap(({ run }) => run ?? []);
    const at = commands.indexOf("node scripts/android-release.ts debug");
    return at === -1 ? [] : [[name, commands[at - 1]]];
  });
  expect(debugChecks).toEqual([["android-debug", "node scripts/android-ci.ts debug"]]);
});

test("Gradle runs tasks side by side and reuses results, while a real release stays uncached", () => {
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
  expect(release).not.toMatch(/actions\/(?:cache|android)\b|android-ci\.ts/);
});

const mainPush = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" };

function cacheSteps(onTestFinished: (done: () => void) => void) {
  const home = mkdtempSync(join(tmpdir(), "android-cache-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const output = join(home, "output");
  function step(command: string, env: Record<string, string> = mainPush, status = "failure") {
    writeFileSync(output, "");
    execFileSync(process.execPath, [resolve("scripts/android-ci.ts"), command], {
      cwd: home,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        RUNNER_TEMP: home,
        GITHUB_OUTPUT: output,
        JOB_STATUS: status,
        ...env,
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
  return { step, add };
}

test("save only new distributions, artifacts and build results", ({ onTestFinished }) => {
  const { step, add } = cacheSteps(onTestFinished);
  step("snapshot");
  add("wrapper/dists/gradle-bin/hash/gradle-bin.zip.lck");
  add("caches/modules-2/metadata-1/index.bin");
  add("caches/build-cache-1/build-cache-1.lock");
  add("caches/build-cache-1/gc.properties");
  add("caches/9.9.3/transforms/.internal/gc.properties");
  expect(step("added")).toBe("downloads=false\nbuild=false");
  add("wrapper/dists/gradle-bin/hash/gradle-bin.zip.ok");
  expect(step("added")).toBe("downloads=true\nbuild=false");
  const restored = add("caches/modules-2/files-2.1/group/name/1/hash/name.pom");
  const cachedEntry = add("caches/build-cache-1/0024523b4bb60e6da4b7902fc459f31b");
  step("snapshot");
  expect(step("added")).toBe("downloads=false\nbuild=false");
  rmSync(restored);
  rmSync(cachedEntry);
  expect(step("added")).toBe("downloads=false\nbuild=false");
  add("caches/modules-2/files-2.1/group/name/1/hash/name.jar");
  expect(step("added")).toBe("downloads=true\nbuild=false");
  step("snapshot");
  add("caches/build-cache-1/2ef22cd9d316ab3174adccfd82c8f157");
  expect(step("added")).toBe("downloads=false\nbuild=true");
});

test("a build script that Gradle compiled is saved with the build results", ({
  onTestFinished,
}) => {
  const { step, add } = cacheSteps(onTestFinished);
  step("snapshot");
  add("caches/9.9.4/kotlin-dsl/scripts/.internal/gc.properties");
  add("caches/9.9.4/kotlin-dsl/scripts/.internal/scripts.lock");
  expect(step("added")).toBe("downloads=false\nbuild=false");
  add("caches/9.9.4/kotlin-dsl/scripts/2497f4f9ef2bdc66132a7a2aa01b7941/metadata.bin");
  expect(step("added")).toBe("downloads=false\nbuild=true");
  step("snapshot");
  expect(step("added")).toBe("downloads=false\nbuild=false");
  add("caches/9.9.4/kotlin-dsl/accessors/42f60e086e4127c67e893847cee10439/metadata.bin");
  expect(step("added")).toBe("downloads=false\nbuild=true");
});

test("a pull request saves no Gradle cache, whatever it built", ({ onTestFinished }) => {
  const { step, add } = cacheSteps(onTestFinished);
  step("snapshot");
  add("wrapper/dists/gradle-bin/hash/gradle-bin.zip.ok");
  add("caches/build-cache-1/0024523b4bb60e6da4b7902fc459f31b");
  for (const env of [
    { GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/1/merge" },
    { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/other" },
  ])
    expect(step("added", env)).toBe("downloads=false\nbuild=false");
  expect(step("added")).toBe("downloads=true\nbuild=true");
});

test.runIf(process.platform === "linux")(
  "a passed job on main keeps the build results it used and drops the others",
  ({ onTestFinished }) => {
    const { step, add } = cacheSteps(onTestFinished);
    const used = add("caches/build-cache-1/0024523b4bb60e6da4b7902fc459f31b");
    const unused = add("caches/build-cache-1/2ef22cd9d316ab3174adccfd82c8f157");
    step("snapshot");
    step("added", mainPush, "success");
    expect([used, unused].filter(existsSync)).toEqual([used, unused]);
    utimesSync(used, new Date(), statSync(used).mtime);
    step("added", mainPush, "cancelled");
    expect(existsSync(unused)).toBe(true);
    const added = add("caches/build-cache-1/38a1c1b6a4c5f3d29e1f0b7a6c5d4e3f");
    step("added", mainPush, "success");
    expect([used, unused, added].filter(existsSync)).toEqual([used, added]);
  },
);

test.runIf(process.platform === "linux")(
  "a passed job on main drops a compiled build script, with its whole folder, that no build used",
  ({ onTestFinished }) => {
    const { step, add } = cacheSteps(onTestFinished);
    const scripts = "caches/9.9.4/kotlin-dsl/scripts";
    const [used, unused] = ["2497f4f9", "42f60e08"].map((name) => ({
      metadata: add(`${scripts}/${name}/metadata.bin`),
      code: add(`${scripts}/${name}/classes/Build_gradle.class`),
    })) as [Record<"metadata" | "code", string>, Record<"metadata" | "code", string>];
    step("snapshot");
    utimesSync(used.metadata, new Date(), statSync(used.metadata).mtime);
    step("added", mainPush, "success");
    expect(Object.values(used).every(existsSync)).toBe(true);
    expect(existsSync(dirname(unused.metadata))).toBe(false);
  },
);

test("a run on main waits for the one before it and checks everything", () => {
  const text = readFileSync(".github/workflows/check.yml", "utf8");
  const { concurrency } = load(text) as { concurrency: Record<string, string> };
  expect(concurrency).toEqual({
    group: "check-${{ github.event.pull_request.number || github.ref }}",
    "cancel-in-progress": "${{ github.event_name == 'pull_request' }}",
  });
  expect(text).toContain("BEFORE: ${{ github.event.pull_request.base.sha }}\n");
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
    start: (random = () => 0.5) => runAndroidChecks("lint", run, { pause, output, random }),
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
    [...gradleTasks.lint, "--info"],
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
  "java.net.ConnectException: Connection refused\n\tat org.gradle.wrapper.Download.download(SourceFile:1)",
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
