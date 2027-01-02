import { globSync, readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { eventOf, jobsForPaths, mergedJobFlags } from "./change-jobs.ts";
import { load } from "./repository-yaml.ts";
import { changedPaths } from "./changed-paths.ts";

const all = {
  windows: true,
  wsl: false,
  lint: true,
  test: true,
  build: true,
  bundle: true,
  package: true,
  android: false,
  release: false,
  way: false,
};
const none = {
  windows: false,
  wsl: false,
  lint: false,
  test: false,
  build: false,
  bundle: false,
  package: false,
  android: false,
  release: false,
  way: false,
};
test("prose-only and empty diffs skip workspace jobs", () => {
  expect(jobsForPaths(["README.md", "apps/web/README.md", "LICENSE"])).toEqual(none);
  expect(jobsForPaths([])).toEqual(none);
});
test("web styling runs lint and build", () => {
  expect(jobsForPaths(["apps/web/src/style.css"])).toEqual({ ...all, windows: false, test: false });
});
test("the server and the shared packages run the bundle job", () => {
  expect(jobsForPaths(["apps/server/src/main.ts"])).toEqual({
    ...all,
    windows: false,
    wsl: true,
  });
  expect(jobsForPaths(["apps/server/node-runtime.json"]).bundle).toBe(true);
  expect(jobsForPaths(["packages/protocol/src/index.ts"]).bundle).toBe(true);
  expect(jobsForPaths(["scripts/bundle-server.ts"]).bundle).toBe(true);
});
test("server prose runs no job", () => {
  expect(jobsForPaths(["apps/server/README.md"])).toEqual(none);
});
test.each(["apps/desktop/src/main.ts", "apps/web/src/App.tsx"])(
  "%s requires every workspace job",
  (path) => {
    expect(jobsForPaths([path])).toEqual({ ...all });
  },
);
test.each(["package.json"])("%s requires all workspace jobs", (path) => {
  expect(jobsForPaths([path])).toEqual({ ...all, android: true, release: true, way: true });
});
test("the workflow requires every job", () => {
  expect(jobsForPaths([".github/workflows/check.yml"])).toEqual({
    ...all,
    wsl: true,
    android: true,
    release: true,
    way: true,
  });
});
test.each(["", "0".repeat(40), "refs/heads/unresolvable:base"])(
  "a missing base (%s) selects every job",
  (base) => {
    expect(jobsForPaths(changedPaths(base, "HEAD"))).toEqual({
      ...all,
      wsl: true,
      android: true,
      release: true,
      way: true,
    });
  },
);

test.each(["apps/android/app/build.gradle.kts", "apps/android/README.md"])(
  "%s selects Android and rehearses build changes",
  (path) => {
    expect(jobsForPaths([path])).toEqual({
      ...none,
      android: true,
      release: path.endsWith(".kts"),
    });
  },
);
test("the way for guests runs its own jobs alone, and its data the scripts that read them", () => {
  for (const path of ["way.go", "go.mod", "go.sum"])
    expect(jobsForPaths([`apps/guest-way/${path}`])).toEqual({ ...none, way: true });
  expect(jobsForPaths(["apps/guest-way/go-toolchain.json"])).toEqual({
    ...none,
    lint: true,
    test: true,
    way: true,
  });
});
test("what builds the way for guests also rehearses the release", () => {
  expect(jobsForPaths(["scripts/guest-way-build.ts"])).toMatchObject({ way: true, release: true });
  expect(jobsForPaths(["scripts/licences/go-modules.json"]).way).toBe(true);
});
test("the Android version alone runs both the version comparison and Android", () => {
  expect(jobsForPaths(["apps/android/version.txt"])).toEqual({
    ...none,
    release: true,
    test: true,
    android: true,
  });
});
test("the protocol package's source sets android and test", () => {
  expect(jobsForPaths(["packages/protocol/src/examples.ts"])).toEqual({ ...all, android: true });
});
test.each([
  "apps/web/src/saved-settings/sync.ts",
  "apps/server/src/saved-settings/keeper.ts",
  "apps/web/src/other-computers/asking.ts",
  "apps/server/src/other-computers/access.ts",
  "tests/android-settings-partner.ts",
  "tests/android-computers-partner.ts",
  "tests/person-computers.ts",
  "tests/phone-commands.ts",
  "tests/saved-settings-app.ts",
  "tests/desktop-support.ts",
])("%s, which a test of the phone runs, sets android", (path) => {
  expect(jobsForPaths([path])).toMatchObject({ android: true, test: true });
});
test.each(["tokens.css", "colours.ts"])("%s sets android and the web jobs", (file) => {
  expect(jobsForPaths([`apps/web/src/theme/${file}`])).toEqual({
    ...all,
    test: file === "colours.ts",
    windows: false,
    android: true,
  });
});
test.each([
  "scripts/verify-apk.ts",
  "scripts/apk-certificate.ts",
  "scripts/release-version.ts",
  "packages/server-release/src/setup.ts",
  "packages/server-release/src/release.ts",
  "scripts/android-setup-export.ts",
  "scripts/android-signing.ts",
  "scripts/android-release.ts",
  "scripts/android-sdk-install.ts",
  ".github/workflows/android-release.yml",
  "scripts/android-tokens.ts",
  "scripts/licences/npm.ts",
  "scripts/android-icons.ts",
  "scripts/android-mission-icons.ts",
  "packages/protocol/src/mission-icons.ts",
  "packages/protocol/src/mission-icon-cases.json",
  "scripts/android-sdk.ts",
  "scripts/android-tokens-convert.test.ts",
  "scripts/check-gradle-wrapper.ts",
  "scripts/gradle-wrapper-check.ts",
  "scripts/gradle-wrapper-check.test.ts",
  "scripts/android-update-export.ts",
  "scripts/release-key.ts",
  "scripts/nightly-version.ts",
  "apps/desktop/nightly-key.pub",
  "apps/desktop/release-key.pub",
  "apps/desktop/src/update/signature.ts",
  "apps/desktop/src/update/signed-list.ts",
  "apps/server/src/phones/authorized-keys-cases.json",
  "apps/web/package.json",
  "apps/web/src/files/left-out-cases.json",
  "apps/web/src/new-session/pi.svg",
  "apps/web/src/schedules/sentence-examples.json",
  "apps/web/src/schedules/template-list.ts",
  ".node-version",
  ".github/actions/install/action.yml",
  ".github/actions/android/action.yml",
])("%s sets android", (path) => {
  expect(jobsForPaths([path]).android).toBe(true);
});
test("an Android path next to a web path sets both", () => {
  expect(jobsForPaths(["apps/android/README.md", "apps/web/src/App.tsx"])).toEqual({
    ...all,
    android: true,
  });
});
test.each(["scripts/dev-server.ts", "apps/web/src/App.tsx", "packages/protocol/package.json"])(
  "%s does not set android",
  (path) => {
    expect(jobsForPaths([path]).android).toBe(false);
  },
);

test.each([
  "apps/web/src/desktop/bridge.ts",
  "apps/web/src/test/dom-setup.ts",
  "apps/web/package.json",
  "apps/web/src/connection/state.ts",
  "apps/web/src/machines/fields.ts",
  "apps/web/src/settings/Connections.tsx",
  "apps/desktop/src/ssh/command.ts",
  "scripts/test-windows.ts",
  "scripts/build-askpass.ts",
  "scripts/change-jobs.ts",
  "tests/windows.test.ts",
  "packages/server-release/src/index.ts",
  "vite.config.ts",
  "tsconfig.base.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".node-version",
  ".github/actions/install/action.yml",
])("%s requires Windows", (path) => expect(jobsForPaths([path]).windows).toBe(true));

test.each([
  "apps/server/src/main.ts",
  "apps/server/tsconfig.json",
  "apps/android/version.txt",
  "scripts/android-sdk.ts",
  "scripts/bundle-server.ts",
])("%s alone skips Windows", (path) => expect(jobsForPaths([path]).windows).toBe(false));

test.each([
  "apps/desktop/src/wsl/transport.ts",
  "packages/ways/src/ways.ts",
  "apps/desktop/src/setup/actions.ts",
  "apps/desktop/src/ssh/carrier.ts",
  "apps/desktop/src/update/requests.ts",
  "apps/server/src/hold.ts",
  "packages/server-release/src/setup.ts",
  "scripts/wsl-system.ts",
  "scripts/wsl-phones.test.ts",
  "apps/desktop/src/browser/streams.ts",
  "apps/server/src/phones/ssh.ts",
  "apps/server/src/port-forwards.ts",
  "scripts/server-bundle.ts",
])("%s sets up a server in WSL", (path) => expect(jobsForPaths([path]).wsl).toBe(true));

test.each([
  "README.md",
  "apps/web/src/App.tsx",
  "apps/server/src/acp.ts",
  "apps/desktop/src/main.ts",
])("%s leaves WSL alone", (path) => expect(jobsForPaths([path]).wsl).toBe(false));

function gateJobs(source: string) {
  const { jobs } = load(source) as {
    jobs: Record<string, { name?: string; needs?: string | string[] }>;
  };
  const gate = jobs.gate;
  expect(gate, ".github/workflows/check.yml must define the gate job.").toBeDefined();
  expect(gate.name ?? "gate", ".github/workflows/check.yml must keep the job name gate.").toBe(
    "gate",
  );
  const others = Object.keys(jobs)
    .filter((key) => key !== "gate" && key !== "windows-server")
    .sort();
  expect(
    [gate.needs ?? []].flat().sort(),
    ".github/workflows/check.yml must define gate with needs listing every other job except windows-server.",
  ).toEqual(others);
  return others;
}

test("gate checks YAML job keys and its displayed name", () => {
  const source =
    "jobs:\n  extra: # extra check\n    runs-on: ubuntu-latest\n  gate:\n    needs: [extra]";
  expect(gateJobs(source)).toEqual(["extra"]);
  expect(gateJobs(source + "\n    name: gate")).toEqual(["extra"]);
  expect(() => gateJobs(source.replace("[extra]", "[]"))).toThrow("every other job");
  expect(() => gateJobs(source + "\n    name: renamed")).toThrow("name gate");
  expect(() => gateJobs(source.replace("gate:", "other:"))).toThrow("gate job");
});

test("gate covers all but the advisory Windows server job, without separate lint or bundle jobs", () => {
  const jobs = gateJobs(readFileSync(".github/workflows/check.yml", "utf8"));
  expect(jobs).toContain("windows");
  expect(jobs).not.toContain("windows-server");
  expect(jobs).not.toContain("lint");
  expect(jobs).not.toContain("bundle");
  expect(jobs).toContain("bundle-arm64");
});

const push = { pullRequest: false };

test("merged job flags cover lint alone, build with lint, bundle alone and package with bundle", () => {
  expect(mergedJobFlags(none, push)).toMatchObject({
    build_job: false,
    lint: false,
    build: false,
    package_job: false,
    package: false,
    bundle: false,
    bundle_only: false,
  });
  expect(mergedJobFlags({ ...none, lint: true }, push)).toMatchObject({
    build_job: true,
    lint: true,
    build: false,
  });
  expect(mergedJobFlags({ ...none, build: true }, push)).toMatchObject({
    build_job: true,
    lint: false,
    build: true,
  });
  expect(mergedJobFlags({ ...none, lint: true, build: true }, push)).toMatchObject({
    build_job: true,
    lint: true,
    build: true,
  });
  expect(mergedJobFlags({ ...none, bundle: true }, push)).toMatchObject({
    package_job: true,
    package: false,
    bundle: true,
    bundle_only: true,
  });
  expect(mergedJobFlags({ ...none, package: true, bundle: true }, push)).toMatchObject({
    package_job: true,
    package: true,
    bundle: true,
    bundle_only: false,
  });
  expect(mergedJobFlags({ ...none, package: true }, push)).toMatchObject({
    package_job: true,
    package: true,
    bundle: false,
    bundle_only: false,
  });
});

const conditions = load(readFileSync(".github/workflows/check.yml", "utf8")) as {
  jobs: Record<string, { if?: string }>;
};

/** Works out the `if` of a job of `check.yml`, which may only compare the event and the outputs of `changes`. */
function starts(job: string, event: string, outputs: Readonly<Record<string, boolean>>) {
  return conditions.jobs[job]!.if!.split(" && ").every((part) => {
    const [, name, value] = /^(\S+) == '(\w+)'$/.exec(part)!;
    if (name === "github.event_name") return event === value;
    const output = name!.replace("needs.changes.outputs.", "");
    expect(outputs, part).toHaveProperty(output);
    return String(outputs[output]) === value;
  });
}

test.each(
  ["pull_request", "push"].flatMap((event) =>
    [true, false].flatMap((android) =>
      [true, false].map((release) => ({ event, android, release })),
    ),
  ),
)(
  "the phone app's release is built or rehearsed: $event, phone $android, release $release",
  ({ event, android, release }) => {
    const outputs = mergedJobFlags(
      { ...none, android, release },
      { pullRequest: event === "pull_request" },
    );
    const rehearsed = starts("release-dry-run", event, outputs);
    expect(rehearsed).toBe(event === "pull_request" && release);
    expect(starts("android-release", event, outputs)).toBe(android && !rehearsed);
  },
);

test.each([
  { event: "pull_request", path: "apps/android/version.txt", built: false },
  { event: "pull_request", path: "scripts/android-ci.ts", built: true },
  { event: "push", path: "apps/android/version.txt", built: true },
])("a $event that changes $path builds the release by itself: $built", ({ event, path, built }) => {
  expect(jobsForPaths([path]).android).toBe(true);
  expect(
    mergedJobFlags(jobsForPaths([path]), eventOf({ GITHUB_EVENT_NAME: event })).android_release,
  ).toBe(built);
});

test("changing only the test shard script or duration table runs the tests", () => {
  for (const path of [
    "scripts/test-durations.json",
    "scripts/test-shard.ts",
    "scripts/test-shards.ts",
  ]) {
    expect(jobsForPaths([path]).test).toBe(true);
    expect(jobsForPaths([path]).lint).toBe(true);
  }
});

test("build runs lint first, package runs bundle check, and each cache key saves from one job", () => {
  const workflow = readFileSync(".github/workflows/check.yml", "utf8").replaceAll("\r\n", "\n");
  const jobSteps = (block: string) => block.trimEnd().split("\n      - ").slice(1);

  const buildJob = workflow.split("\n  build:\n")[1]!.split(/\n  [\w-]+:/)[0]!;
  expect(buildJob).toContain("if: needs.changes.outputs.build_job == 'true'");
  const buildSteps = jobSteps(buildJob);
  const lintIndex = buildSteps.findIndex((step) => step.includes("run: pnpm lint"));
  const buildIndex = buildSteps.findIndex((step) => step.includes("run: pnpm build"));
  const smokeIndex = buildSteps.findIndex((step) => step.includes("run: pnpm smoke"));
  expect(lintIndex).toBeGreaterThan(-1);
  expect(buildIndex).toBeGreaterThan(lintIndex);
  expect(smokeIndex).toBeGreaterThan(buildIndex);
  expect(buildSteps[lintIndex]).toContain("if: needs.changes.outputs.lint == 'true'");
  expect(buildSteps[lintIndex]).not.toContain("needs.changes.outputs.build");
  expect(buildSteps[buildIndex]).toContain("if: needs.changes.outputs.build == 'true'");
  expect(buildSteps[smokeIndex]).toContain("if: needs.changes.outputs.build == 'true'");

  const packageJob = workflow.split("\n  package:\n")[1]!.split(/\n  [\w-]+:/)[0]!;
  expect(packageJob).toContain("if: needs.changes.outputs.package_job == 'true'");
  const packageSteps = jobSteps(packageJob);
  const packageRun = packageSteps.find((step) =>
    step.includes('run: pnpm package --build "${BUILD_ID:0:12}"'),
  );
  const bundleOnlyRun = packageSteps.find((step) =>
    step.includes('run: pnpm bundle:server --build "${BUILD_ID:0:12}"'),
  );
  const checkPackage = packageSteps.find((step) => step.includes("run: pnpm check:package"));
  const checkBundle = packageSteps.find((step) => step.includes("run: pnpm check:bundle"));
  const checkBare = packageSteps.find((step) => step.includes("run: pnpm check:bare"));
  const uploadLinux = packageSteps.find((step) => step.includes("name: whaleshark-linux-x64"));
  const uploadServer = packageSteps.find((step) =>
    step.includes("name: whaleshark-server-linux-x64"),
  );
  expect(packageRun).toContain("if: needs.changes.outputs.package == 'true'");
  expect(bundleOnlyRun).toContain("if: needs.changes.outputs.bundle_only == 'true'");
  expect(checkPackage).toContain("if: needs.changes.outputs.package == 'true'");
  expect(checkBundle).toContain("if: needs.changes.outputs.bundle == 'true'");
  expect(checkBundle).not.toContain("needs.changes.outputs.package");
  expect(checkBare).toContain("if: needs.changes.outputs.bundle == 'true'");
  expect(uploadLinux).toContain("if: needs.changes.outputs.package == 'true'");
  expect(uploadServer).toContain("if: needs.changes.outputs.bundle == 'true'");
  expect(uploadServer).not.toContain("needs.changes.outputs.package");
  expect(uploadServer).toContain(
    "path: apps/server/dist/bundle/whaleshark-server-*-linux-x64.tar.gz",
  );

  const jobBlocks = workflow
    .split("\njobs:\n")[1]!
    .split(/\n(?=  [\w-]+:\n)/)
    .map((block) => {
      const match = /^  ([\w-]+):\n([\s\S]*)$/.exec(block);
      return match ? ([match[1]!, match[2]!] as const) : undefined;
    })
    .filter((entry): entry is readonly [string, string] => entry !== undefined);
  const saveJobsByCache = new Map<string, string[]>();
  for (const [name, body] of jobBlocks) {
    const runner = /runs-on:\s*(\S+)/.exec(body)?.[1] ?? "unknown";
    if (body.includes('save-cache: "true"')) {
      const key = `pnpm:${runner}`;
      saveJobsByCache.set(key, [...(saveJobsByCache.get(key) ?? []), name!]);
    }
    for (const match of body.matchAll(
      /uses: actions\/cache@[a-f0-9]{40}[^\n]*\n(?:[ \t]+(?:if|id|continue-on-error):[^\n]*\n)*[ \t]+with:\n[ \t]+path:[^\n]*\n[ \t]+key:\s*([^\n]+)/g,
    )) {
      const key = `${runner}:${match[1]!.trim()}`;
      saveJobsByCache.set(key, [...(saveJobsByCache.get(key) ?? []), name!]);
    }
  }
  expect(saveJobsByCache.size).toBeGreaterThan(0);
  for (const [key, writers] of saveJobsByCache) {
    expect(writers, `cache ${key} has multiple savers`).toHaveLength(1);
  }
});

test("Windows uses the path decision and the read-only pull request workflow", () => {
  const workflow = readFileSync(".github/workflows/check.yml", "utf8").replaceAll("\r\n", "\n");
  expect(workflow.split("concurrency:")[0]).toBe(
    "name: check\non:\n  pull_request:\n    branches: [main]\n  push:\n    branches: [main]\npermissions:\n  contents: read\n",
  );
  expect(workflow.match(/^\s*permissions:/gm)).toHaveLength(1);
  expect(workflow).toContain("      windows: ${{ steps.paths.outputs.windows }}");
  const job = workflow.split("\n  windows:\n")[1]!.split(/\n  [\w-]+:/)[0];
  expect(job).toContain(
    "    needs: changes\n    if: needs.changes.outputs.windows == 'true'\n    runs-on: windows-latest\n    timeout-minutes: 15",
  );
  expect(job).toContain(
    "persist-credentials: false\n      - uses: ./.github/actions/install\n      - run: pnpm test:windows desktop",
  );
  const server = workflow.split("\n  windows-server:\n")[1]!.split(/\n  [\w-]+:/)[0]!;
  expect(server).toContain("    needs: changes\n");
  expect(server).toContain("    runs-on: windows-latest\n");
  expect(server).toContain(
    "persist-credentials: false\n      - uses: ./.github/actions/install\n      - run: pnpm test:windows server",
  );
  expect(server).not.toContain("continue-on-error");
  const flags = { ...jobsForPaths(["apps/server/src/main.ts"]) };
  expect(starts("windows-server", "pull_request", flags)).toBe(true);
  expect(starts("windows-server", "pull_request", none)).toBe(false);
  expect(starts("windows-server", "push", flags)).toBe(false);
  expect(workflow.split("\n  gate:\n")[1]).toContain("    if: always()\n");
});

test("the independent Windows package job follows the package decision and uploads only the checked installer", () => {
  expect(jobsForPaths(undefined).package).toBe(true);
  expect(jobsForPaths(["scripts/desktop-package.ts"]).package).toBe(true);
  expect(jobsForPaths(["README.md"]).package).toBe(false);
  const workflow = readFileSync(".github/workflows/check.yml", "utf8").replaceAll("\r\n", "\n");
  const job = workflow.split("\n  package-windows:\n")[1]!.split(/\n  [\w-]+:/)[0]!;
  expect(job).toContain(
    "    needs: [changes, package]\n    if: needs.changes.outputs.package == 'true'\n    runs-on: windows-latest\n    timeout-minutes: 20\n    env:\n      ELECTRON_BUILDER_COMPRESSION_LEVEL: \"3\"\n    steps:",
  );
  expect(job).toContain("persist-credentials: false\n      - uses: ./.github/actions/install");
  expect(job).toContain(
    "run: node scripts/windows-build-id.ts\n      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n        with:\n          name: whaleshark-server-win32-x64\n          path: server\n      - run: pnpm package --build ${{ steps.installer.outputs.build }} --server server\n      - run: pnpm check:package",
  );
  expect(job).toContain(
    "name: whaleshark-windows-x64\n          path: apps/desktop/dist/package/${{ steps.installer.outputs.name }}\n          retention-days: 7\n          if-no-files-found: error",
  );
  expect(workflow.split("\n  gate:\n")[1]).toContain("package-windows");
  expect(workflow.match(/COMPRESSION_LEVEL/g)).toHaveLength(1);
  for (const file of globSync(".github/{workflows,actions}/**/*.yml"))
    if (!file.endsWith("check.yml"))
      expect(readFileSync(file, "utf8"), file).not.toContain("COMPRESSION_LEVEL");
});

test("every job has a fixed name, so a skipped job never shows an unfilled expression", () => {
  const names = (file: string) => {
    const { jobs } = load(readFileSync(`.github/workflows/${file}.yml`, "utf8")) as {
      jobs: Record<string, { name?: string; strategy?: unknown }>;
    };
    for (const [key, { strategy }] of Object.entries(jobs))
      expect(strategy, `${key} must not use a matrix`).toBeUndefined();
    return Object.fromEntries(Object.entries(jobs).map(([key, { name }]) => [key, name]));
  };
  expect(names("check")).toEqual({
    changes: "Find what changed",
    links: "Links in the guide",
    "test-1": "Tests: 1 of 10",
    "test-2": "Tests: 2 of 10",
    "test-3": "Tests: 3 of 10",
    "test-4": "Tests: 4 of 10",
    "test-5": "Tests: 5 of 10",
    "test-6": "Tests: 6 of 10",
    "test-7": "Tests: 7 of 10",
    "test-8": "Tests: 8 of 10",
    "test-9": "Tests: 9 of 10",
    "test-10": "Tests: 10 of 10",
    windows: "Tests: Windows",
    "windows-server": "Server tests on Windows",
    "wsl-servers": "Servers for WSL",
    wsl: "Server in WSL",
    build: "Lint, types and desktop start-up",
    "package-windows": "Windows installer",
    "bundle-windows": "Server bundle on Windows",
    package: "Linux app and server",
    "bundle-arm64": "Server for ARM",
    "guest-way": "Way for guests: x64",
    "guest-way-arm64": "Way for guests: ARM",
    "android-tests-1": "Android: app tests 1 of 5",
    "android-tests-2": "Android: app tests 2 of 5",
    "android-tests-3": "Android: app tests 3 of 5",
    "android-tests-4": "Android: app tests 4 of 5",
    "android-tests-5": "Android: app tests 5 of 5",
    "android-parts": "Android: other parts and release lint",
    "android-lint": "Android: lint",
    "android-debug": "Android: debug app",
    "android-release": "Android: release build",
    "release-dry-run": "Release rehearsal: stable",
    "release-dry-run-nightly": "Release rehearsal: nightly",
    gate: undefined,
  });
  expect(names("release-build")).toEqual({
    version: "Version",
    "server-x64": "Server for x64",
    "server-windows": "Server for Windows",
    "server-arm64": "Server for ARM",
    "guest-way-x64": "Way for guests: x64",
    "guest-way-arm64": "Way for guests: ARM",
    "release-list": "Server list",
    linux: "Linux app",
    windows: "Windows app",
    "android-compile": "Android code",
    "android-test": "Android app",
    "assemble-test": "Assemble the release",
  });
});

test.each([
  ".github/workflows/release.yml",
  ".github/workflows/release-build.yml",
  ".github/workflows/android-release.yml",
  ".github/workflows/nightly.yml",
  ".github/actions/install/action.yml",
  ".github/actions/android/action.yml",
  "scripts/release-files.ts",
  "scripts/set-version.ts",
  "scripts/android-signing.ts",
  "scripts/android-setup-export.ts",
  "apps/server/package.json",
  "apps/desktop/package.json",
  "packages/server-release/src/release.ts",
  "apps/android/signing-certificate.txt",
  "apps/android/nightly-signing-certificate.txt",
  "apps/android/app/src/nightly/res/values/strings.xml",
  "apps/desktop/nightly-key.pub",
  "scripts/next-nightly.ts",
  "apps/android/version.txt",
  "package.json",
  "pnpm-lock.yaml",
])("%s selects the rehearsal and Android", (path) => {
  expect(jobsForPaths([path])).toMatchObject({ release: true, android: true });
});
test.each([
  "apps/desktop/src/update/signature.ts",
  "apps/desktop/askpass.json",
  "scripts/windows-helper.ts",
  "apps/android/app/src/main/AndroidManifest.xml",
  "apps/desktop/src/carried-server.ts",
  "apps/desktop/release-key.pub",
  "apps/desktop/src/packager.ts",
  "scripts/desktop-package.ts",
  "scripts/bundle-server.ts",
  "scripts/server-tarball.ts",
  "scripts/package-check.ts",
  "apps/server/node-runtime.json",
  "apps/android/gradle/libs.versions.toml",
  "apps/android/setup/build.gradle.kts",
  "apps/desktop/vite.config.ts",
  "apps/web/package.json",
  "apps/server/src/bundle/version.ts",
])("%s rehearses the release", (path) => expect(jobsForPaths([path]).release).toBe(true));
