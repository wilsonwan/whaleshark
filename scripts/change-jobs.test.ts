import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { jobsForPaths } from "./change-jobs.ts";
import { changedPaths } from "./changed-paths.ts";

const all = {
  windows: true,
  lint: true,
  test: true,
  build: true,
  bundle: true,
  package: true,
  android: false,
  release: false,
};
const none = {
  windows: false,
  lint: false,
  test: false,
  build: false,
  bundle: false,
  package: false,
  android: false,
  release: false,
};
test("prose-only and empty diffs skip workspace jobs", () => {
  expect(jobsForPaths(["README.md", "apps/web/README.md", "LICENSE"])).toEqual(none);
  expect(jobsForPaths([])).toEqual(none);
});
test("web styling runs lint and build", () => {
  expect(jobsForPaths(["apps/web/src/style.css"])).toEqual({ ...all, windows: false, test: false });
});
test("the server and the shared packages run the bundle job", () => {
  expect(jobsForPaths(["apps/server/src/main.ts"])).toEqual({ ...all, windows: false });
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
  expect(jobsForPaths([path])).toEqual({ ...all, android: true, release: true });
});
test("the workflow requires every job", () => {
  expect(jobsForPaths([".github/workflows/check.yml"])).toEqual({
    ...all,
    android: true,
    release: true,
  });
});
test.each(["", "0".repeat(40), "refs/heads/unresolvable:base"])(
  "a missing base (%s) selects every job",
  (base) => {
    expect(jobsForPaths(changedPaths(base, "HEAD"))).toEqual({
      ...all,
      android: true,
      release: true,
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
test("the tokens set android and the web jobs", () => {
  expect(jobsForPaths(["apps/web/src/theme/tokens.css"])).toEqual({
    ...all,
    test: false,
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
  "scripts/android-sdk.ts",
  "scripts/android-tokens-convert.test.ts",
  "scripts/check-gradle-wrapper.ts",
  "scripts/gradle-wrapper-check.ts",
  "scripts/gradle-wrapper-check.test.ts",
  ".node-version",
  ".github/actions/install/action.yml",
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

test("gate depends on every job, including Windows", () => {
  const workflow = readFileSync(".github/workflows/check.yml", "utf8");
  const jobs = [...workflow.matchAll(/^  ([\w-]+):$/gm)]
    .map((m) => m[1])
    .filter((name) => name !== "gate" && name !== "push" && name !== "pull_request");
  expect(jobs).toContain("windows");
  expect(
    workflow
      .match(/  gate:\n    needs:\s+\[([^\]]+)\]/)?.[1]
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean)
      .sort(),
  ).toEqual(jobs.sort());
});

test("Windows uses the path decision and the read-only pull request workflow", () => {
  const workflow = readFileSync(".github/workflows/check.yml", "utf8").replaceAll("\r\n", "\n");
  expect(workflow.split("concurrency:")[0]).toBe(
    "name: check\non:\n  pull_request:\n  push:\n    branches: [main]\npermissions:\n  contents: read\n",
  );
  expect(workflow.match(/^\s*permissions:/gm)).toHaveLength(1);
  expect(workflow).toContain("      windows: ${{ steps.paths.outputs.windows }}");
  const job = workflow.split("\n  windows:\n")[1]!.split(/\n  [\w-]+:/)[0];
  expect(job).toContain(
    "    needs: changes\n    if: needs.changes.outputs.windows == 'true'\n    runs-on: windows-latest\n    timeout-minutes: 15",
  );
  expect(job).toContain(
    "persist-credentials: false\n      - uses: ./.github/actions/install\n      - run: pnpm test:windows",
  );
  expect(workflow.split("\n  gate:\n")[1]).toContain("    if: always()\n");
});

test("the independent Windows package job follows the package decision and uploads only the checked installer", () => {
  expect(jobsForPaths(undefined).package).toBe(true);
  expect(jobsForPaths(["scripts/desktop-package.ts"]).package).toBe(true);
  expect(jobsForPaths(["README.md"]).package).toBe(false);
  const workflow = readFileSync(".github/workflows/check.yml", "utf8").replaceAll("\r\n", "\n");
  const job = workflow.split("\n  package-windows:\n")[1]!.split(/\n  [\w-]+:/)[0]!;
  expect(job).toContain(
    "    needs: changes\n    if: needs.changes.outputs.package == 'true'\n    runs-on: windows-latest\n    timeout-minutes: 20",
  );
  expect(job).toContain("persist-credentials: false\n      - uses: ./.github/actions/install");
  expect(job).toContain(
    "run: node scripts/windows-build-id.ts\n      - run: pnpm package --build ${{ steps.installer.outputs.build }}\n      - run: pnpm check:package",
  );
  expect(job).toContain(
    "name: whaleshark-windows-x64\n          path: apps/desktop/dist/package/${{ steps.installer.outputs.name }}\n          retention-days: 7\n          if-no-files-found: error",
  );
  expect(workflow.split("\n  gate:\n")[1]).toContain("package-windows");
});

test.each([
  ".github/workflows/release.yml",
  ".github/workflows/release-build.yml",
  ".github/workflows/android-release.yml",
  ".github/actions/install/action.yml",
  "scripts/release-files.ts",
  "scripts/set-version.ts",
  "scripts/android-signing.ts",
  "scripts/android-setup-export.ts",
  "apps/server/package.json",
  "apps/desktop/package.json",
  "packages/server-release/src/release.ts",
  "apps/android/signing-certificate.txt",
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
