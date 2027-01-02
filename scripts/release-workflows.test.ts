import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { wayPlatforms } from "./guest-way-toolchain.ts";

const read = (name: string) => readFileSync(name, "utf8").replaceAll("\r\n", "\n");
const workflow = (name: string) => read(".github/workflows/" + name + ".yml");
const build = workflow("release-build");
const tag = workflow("release");
const ci = workflow("check");
const sign = workflow("android-release");
const nightly = workflow("nightly");
const install = read(".github/actions/install/action.yml");
const android = read(".github/actions/android/action.yml");

const checkout = `uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false`;
const workspace = 'uses: ./.github/actions/install\n        with:\n          cache: "false"';
const node = `uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version-file: .node-version
          package-manager-cache: false`;
const download = (
  name: string,
  path: string,
) => `uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          name: ${name}
          path: ${path}`;
const downloadWay = (
  kind: string,
  path: string,
) => `uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          pattern: release-guest-way${kind}.*
          merge-multiple: true
          path: ${path}`;
const upload = (
  name: string,
  path: string,
  days = "${{ github.event_name == 'pull_request' && 1 || 7 }}",
) => `uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: ${name}
          path: ${path}
          retention-days: ${days}
          if-no-files-found: error`;
const version = "${{ needs.version.outputs.version }}";
const suffix = "${{ inputs.nightly && '-nightly' || '' }}";
const nightlyLine = "      WHALESHARK_NIGHTLY_VERSION: ${{ needs.version.outputs.nightly }}\n";
const nightlyEnv = "    env:\n" + nightlyLine;
const checked = "${{ needs.build.outputs.version }}";

function job(text: string, name: string) {
  return text
    .split("\n  " + name + ":\n")[1]
    .split(/\n  [\w-]+:/)[0]
    .trimEnd()
    .split("\n      - ");
}
function steps(
  name: string,
  needs: string,
  minutes: number,
  extra = "",
  runner = "ubuntu-latest",
  condition = "",
) {
  return `${name && `    name: ${name}\n`}    needs: ${needs}
${condition}    runs-on: ${runner}
    timeout-minutes: ${minutes}
${extra}    steps:`;
}
const jobs = (text: string) =>
  [...text.split("\njobs:\n")[1].matchAll(/^  ([\w-]+):$/gm)].map((m) => m[1]);
const pr = "    if: github.event_name == 'pull_request'\n";
const assembly = (apk: string, kind = "") => [
  checkout,
  workspace,
  download("release-linux" + kind, "incoming/linux"),
  download("release-windows" + kind, "incoming/windows"),
  download("release-server-x64" + kind, "incoming/x64"),
  download("release-server-arm64" + kind, "incoming/arm64"),
  downloadWay(kind, "incoming/way"),
  download("server-release" + kind, "incoming/list"),
  download(apk, "incoming/android"),
  'run: node scripts/release-collect.ts incoming files "$VERSION"',
  'run: node scripts/release-assemble.ts files "$VERSION"',
];

test("the read-only rehearsal is gated and cannot invoke signing or draft jobs", () => {
  for (const text of [ci, tag, build, sign, nightly, install, android])
    expect(text).not.toMatch(/pull_request_target|secrets: inherit|set -x|self-hosted/i);
  for (const text of [ci, build, install, android])
    expect(text).not.toMatch(
      /\bsecrets\b|environment:|contents: write|github.token|GH_TOKEN|android-release\.yml|release\.yml|release-draft\.ts|ANDROID_RELEASE_|ANDROID_NIGHTLY_|NIGHTLY_SIGNING_KEY|nightly\.yml|(?:plan|sign|publish)-nightly\.ts|signing-certificate|release-key/i,
    );
  expect(ci).toContain("release: ${{ steps.paths.outputs.release }}");
  for (const [key, kind, nightly] of [
    ["release-dry-run", "stable", false],
    ["release-dry-run-nightly", "nightly", true],
  ] as const)
    expect(job(ci, key)).toEqual([
      `    name: "Release rehearsal: ${kind}"
    needs: changes
    if: github.event_name == 'pull_request' && needs.changes.outputs.release == 'true'
    uses: ./.github/workflows/release-build.yml
    with:
      nightly: ${nightly}`,
    ]);
  const [gate, ...checks] = job(ci, "gate");
  expect(gate).toContain("release-dry-run,");
  expect(gate).toContain("release-dry-run-nightly,");
  expect(gate.slice(gate.indexOf("    if:"))).toBe(`    if: always()
    runs-on: ubuntu-latest
    timeout-minutes: 2
    steps:`);
  expect(checks).toEqual([
    `env:
          RESULTS: \${{ toJSON(needs.*.result) }}
        run: jq -e 'all(.[]; . == "success" or . == "skipped")' <<< "$RESULTS"`,
  ]);
  expect(ci).not.toMatch(/WHALESHARK_RELEASE_LIST|server-release-files/);
  expect(build.split("  version:\n    name:")[0]).toBe(`name: Build release files
on:
  workflow_call:
    inputs:
      nightly:
        type: boolean
        default: false
      version:
        description: The nightly version to build, when this is not a rehearsal
        type: string
        default: ""
    outputs:
      version:
        value: \${{ jobs.version.outputs.version }}
permissions:
  contents: read
jobs:
`);
  expect(jobs(build)).toEqual([
    "version",
    "server-x64",
    "server-windows",
    "server-arm64",
    "guest-way-x64",
    "guest-way-arm64",
    "release-list",
    "linux",
    "windows",
    "android-compile",
    "android-test",
    "assemble-test",
  ]);
  expect(jobs(tag)).toEqual(["build", "android", "assemble", "draft"]);
  expect(job(build, "version")).toEqual([
    `    name: Version
    runs-on: ubuntu-latest
    timeout-minutes: 10
    outputs:
      version: \${{ steps.check.outputs.version }}
      nightly: \${{ steps.check.outputs.nightly }}
    steps:`,
    checkout + "\n          fetch-depth: 0",
    workspace,
    `id: check
        env:
          DELETED: \${{ github.event.deleted }}
          NIGHTLY: \${{ inputs.nightly }}
          NIGHTLY_VERSION: \${{ inputs.version }}
        run: node scripts/check-release-event.ts`,
  ]);
});

test("both cold native builds supply the one list to both desktop packages", () => {
  for (const arch of ["x64", "arm64"])
    expect(job(build, "server-" + arch)).toEqual([
      steps(
        arch === "x64" ? "Server for x64" : "Server for ARM",
        "[version, guest-way-x64, guest-way-arm64]",
        15,
        nightlyEnv,
        arch === "x64" ? "ubuntu-latest" : "ubuntu-24.04-arm",
      ),
      checkout,
      workspace,
      downloadWay(suffix, "way"),
      `run: pnpm bundle:server${arch === "x64" ? "" : " --platform linux-arm64"} --way way`,
      "run: pnpm check:bundle",
      "run: pnpm check:bare",
      upload(
        "release-server-" + arch + suffix,
        `apps/server/dist/bundle/whaleshark-server-${version}-linux-${arch}.tar.gz`,
      ),
    ]);
  expect(job(build, "release-list")).toEqual([
    steps("Server list", "[version, server-x64, server-arm64]", 10),
    checkout,
    workspace,
    download("release-server-x64" + suffix, "x64"),
    download("release-server-arm64" + suffix, "arm64"),
    "run: node scripts/server-release-files.ts x64 arm64\n        env:\n          RELEASE_VERSION: " +
      version,
    upload("server-release" + suffix, "x64/server-release.json"),
  ]);
  for (const linux of [true, false]) {
    const os = linux ? "linux" : "windows";
    const env =
      nightlyEnv +
      "      WHALESHARK_RELEASE_LIST: list/server-release.json\n" +
      (linux ? "      WHALESHARK_PACKAGE_CHECK_DIR: /tmp/whaleshark-package-check\n" : "");
    const name = linux
      ? `Whaleshark-${version}-x86_64.AppImage`
      : `Whaleshark-Setup-${version}-x64.exe`;
    expect(job(build, os)).toEqual([
      steps(
        linux ? "Linux app" : "Windows app",
        linux
          ? "[version, guest-way-x64, guest-way-arm64, release-list]"
          : "[version, release-list, server-windows]",
        30,
        env,
        linux ? "ubuntu-latest" : "windows-latest",
      ),
      checkout,
      workspace,
      download("server-release" + suffix, "list"),
      ...(linux
        ? [downloadWay(suffix, "way"), "run: pnpm package --way way"]
        : [
            download("release-server-windows" + suffix, "server"),
            "run: pnpm package --server server",
          ]),
      ...(linux
        ? [
            'run: node scripts/allow-electron-userns.ts "$WHALESHARK_PACKAGE_CHECK_DIR/squashfs-root/whaleshark"',
          ]
        : []),
      "run: pnpm check:package",
      upload("release-" + os + suffix, "apps/desktop/dist/package/" + name),
    ]);
  }
});

test("the way for guests is built once for each processor, and only what holds a server gets it", () => {
  for (const platform of wayPlatforms) {
    const arch = platform.replace("linux-", "");
    expect(job(build, "guest-way-" + arch)).toEqual([
      steps(`"Way for guests: ${arch === "x64" ? "x64" : "ARM"}"`, "version", 15, nightlyEnv),
      checkout,
      workspace,
      "run: pnpm way build " + platform,
      upload(
        `release-guest-way${suffix}.${platform}`,
        `apps/guest-way/dist/whaleshark-guest-way-${version}-${platform}.gz`,
      ),
    ]);
  }
  for (const name of ["release-list", "windows"])
    expect(job(build, name).join("\n")).not.toContain("guest-way");
});

const prepareAndroid = "uses: ./.github/actions/android";

test("only the Android rehearsal of a pull request restores Gradle caches, and it saves none", () => {
  for (const name of ["android-compile", "android-test"]) {
    const rehearsal = job(build, name);
    expect(rehearsal[0]).toContain(pr);
    expect(rehearsal.filter((step) => step.startsWith(prepareAndroid))).toHaveLength(1);
  }
  expect(build.split(prepareAndroid)).toHaveLength(3);
  expect(android.match(/actions\/cache\S*(?=@)/g)).toEqual(Array(3).fill("actions/cache/restore"));
  expect(build).not.toContain("actions/cache");
  for (const text of [tag, sign]) expect(text).not.toMatch(/actions\/(?:cache|android)\b/);
});

test("the disposable signing path cleans up and stops after recording a draft", () => {
  const apk = "apps/android/app/build/outputs/apk/release/whaleshark-android-" + version + ".apk";
  const prepared = prepareAndroid + "\n        with:\n          build-cache: release";
  const code = ["release-android-code" + suffix, "~/.gradle/caches/build-cache-1"] as const;
  expect(job(build, "android-compile")).toEqual([
    steps("Android code", "version", 30, nightlyEnv, "ubuntu-latest", pr),
    checkout,
    workspace,
    prepared,
    "run: node scripts/android-release.ts compile",
    "run: node scripts/android-release.ts clean\n        if: always()",
    upload(...code, "1"),
  ]);
  expect(job(build, "android-test")).toEqual([
    steps(
      "Android app",
      "[version, release-list, android-compile]",
      30,
      nightlyEnv,
      "ubuntu-latest",
      pr,
    ),
    checkout,
    workspace,
    prepared,
    download(...code),
    download("server-release" + suffix, "${{ runner.temp }}/server-release"),
    'run: node scripts/android-release.ts check\n        env:\n          SERVER_RELEASE: "true"',
    "run: node scripts/android-release.ts clean\n        if: always()",
    upload(
      "release-android-test" + suffix,
      `|\n            ${apk}\n            ${apk}.sha256`,
      "1",
    ),
  ]);
  expect(job(build, "assemble-test")).toEqual([
    steps(
      "Assemble the release",
      "[version, guest-way-x64, guest-way-arm64, linux, windows, android-test]",
      10,
      `    env:\n      VERSION: ${version}\n`,
      "ubuntu-latest",
      pr,
    ),
    ...assembly("release-android-test" + suffix, suffix),
    'run: node scripts/release-rehearse.ts files "$VERSION"',
  ]);
});

test("only tag pushes call signing by name and only draft can write", () => {
  const keys = ["KEYSTORE", "STORE_PASSWORD", "KEY_ALIAS", "KEY_PASSWORD"].map(
    (s) => "ANDROID_RELEASE_" + s,
  );
  expect(tag.split("\n  assemble:\n")[0]).toBe(`name: Draft a release
on:
  push:
    tags: ["v*", "!v*-nightly.*"]
permissions:
  contents: read
concurrency:
  group: release-\${{ github.ref }}
  cancel-in-progress: false
jobs:
  build:
    if: github.event.deleted == false
    uses: ./.github/workflows/release-build.yml
  android:
    needs: build
    uses: ./.github/workflows/android-release.yml
    with:
      version: ${checked}
      server-release: true
    secrets:
${keys.map((key) => `      ${key}: \${{ secrets.${key} }}`).join("\n")}`);
  expect(job(tag, "assemble")).toEqual([
    steps("", "[build, android]", 10, `    env:\n      VERSION: ${checked}\n`),
    ...assembly("whaleshark-android-" + checked),
    upload("release-files", "files", "30"),
  ]);
  expect(job(tag, "draft")).toEqual([
    `    needs: [build, assemble]
    permissions:
      contents: write
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:`,
    checkout,
    node,
    download("release-files", "files"),
    `run: node scripts/release-draft.ts files "$VERSION"
        env:
          VERSION: ${checked}
          GH_TOKEN: \${{ github.token }}`,
  ]);
});

test("a nightly run is planned, built, signed and published by scripts, one run at a time", () => {
  expect(nightly.split("\n  plan:\n")[0]).toBe(`name: Publish a nightly
on:
  workflow_run:
    workflows: [check]
    types: [completed]
    branches: [main]
  schedule:
    - cron: "7-57/10 * * * *"
  workflow_dispatch:
permissions:
  contents: read
concurrency:
  group: nightly
  cancel-in-progress: false
  queue: max
jobs:`);
  expect(jobs(nightly)).toEqual(["plan", "build", "android", "sign", "publish"]);
  expect(job(nightly, "plan")).toEqual([
    `    permissions:
      contents: read
      actions: read
    runs-on: ubuntu-latest
    timeout-minutes: 10
    outputs:
      version: \${{ steps.plan.outputs.version }}
    steps:`,
    checkout + "\n          fetch-depth: 0",
    workspace,
    `id: plan
        run: node scripts/plan-nightly.ts
        env:
          NIGHTLY: \${{ vars.NIGHTLY }}
          CHECK_EVENT: \${{ github.event.workflow_run.event }}
          GH_TOKEN: \${{ github.token }}`,
  ]);
  expect(nightly.match(/github\.event\./g)).toHaveLength(1);
  expect(job(nightly, "build")).toEqual([
    `    needs: plan
    if: needs.plan.outputs.version != ''
    uses: ./.github/workflows/release-build.yml
    with:
      nightly: true
      version: \${{ needs.plan.outputs.version }}`,
  ]);
  expect(job(nightly, "android")[0]).toContain(`    needs: build
    uses: ./.github/workflows/android-release.yml
    with:
      version: ${checked}
      server-release: true
      nightly: true
    secrets:
`);
  expect(job(nightly, "sign")).toEqual([
    steps(
      "",
      "[build, android]",
      10,
      `    environment: nightly\n    env:\n      VERSION: ${checked}\n`,
    ),
    ...assembly("whaleshark-android-" + checked, "-nightly"),
    `run: node scripts/sign-nightly.ts files "$VERSION"
        env:
          NIGHTLY_SIGNING_KEY: \${{ secrets.NIGHTLY_SIGNING_KEY }}`,
    "run: pnpm release:check files",
    upload("nightly-files", "files", "7"),
  ]);
  expect(job(nightly, "publish")).toEqual([
    `    needs: [build, sign]
    permissions:
      contents: write
      pull-requests: read
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:`,
    checkout + "\n          fetch-depth: 0",
    node,
    download("nightly-files", "files"),
    `run: node scripts/publish-nightly.ts files "$VERSION"
        env:
          VERSION: ${checked}
          GH_TOKEN: \${{ github.token }}`,
  ]);
});

test("only ordinary installs restore the pnpm store", () => {
  expect(install.split("  steps:\n")[0]).toContain('    default: "true"');
  expect(install.split("  steps:\n")[0]).toContain("save-cache:\n    description:");
  expect(install.trimEnd().split("\n    - ").slice(1)).toEqual([
    node.replaceAll("\n  ", "\n"),
    `shell: bash
      run: npm install --global "$(node -p 'require("./package.json").packageManager')"`,
    `id: store
      if: inputs.cache == 'true'
      shell: bash
      run: echo "path=$(pnpm store path)" >> "$GITHUB_OUTPUT"`,
    `uses: actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0
      if: inputs.cache == 'true' && inputs.save-cache != 'true'
      with:
        path: \${{ steps.store.outputs.path }}
        key: pnpm-\${{ runner.os }}-\${{ runner.arch }}-\${{ hashFiles('pnpm-lock.yaml') }}
        restore-keys: pnpm-\${{ runner.os }}-\${{ runner.arch }}-`,
    `uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0
      if: inputs.cache == 'true' && inputs.save-cache == 'true'
      with:
        path: \${{ steps.store.outputs.path }}
        key: pnpm-\${{ runner.os }}-\${{ runner.arch }}-\${{ hashFiles('pnpm-lock.yaml') }}
        restore-keys: pnpm-\${{ runner.os }}-\${{ runner.arch }}-`,
    "shell: bash\n      run: pnpm install --frozen-lockfile",
  ]);
});
