import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";

const workflow = readFileSync(".github/workflows/android-release.yml", "utf8");
const ci = readFileSync(".github/workflows/check.yml", "utf8");
const prepare = readFileSync(".github/actions/android/action.yml", "utf8");
const [header, ...steps] = workflow.trimEnd().split("\n      - ");
const stableSecrets = [
  "ANDROID_RELEASE_KEYSTORE",
  "ANDROID_RELEASE_STORE_PASSWORD",
  "ANDROID_RELEASE_KEY_ALIAS",
  "ANDROID_RELEASE_KEY_PASSWORD",
];
const nightlySecrets = stableSecrets.map((name) => name.replace("RELEASE", "NIGHTLY"));
const secrets = [...stableSecrets, ...nightlySecrets];

test("only a called or manually dispatched release can sign, with read-only access", () => {
  expect(workflow).not.toMatch(/pull_request_target|set -x|secrets: inherit/i);
  expect(header).toBe(`name: Android release
on:
  workflow_call:
    inputs:
      version:
        type: string
        required: true
      server-release:
        type: boolean
        default: false
      nightly:
        type: boolean
        default: false
    secrets:
${secrets.map((name) => `      ${name}:\n        required: false`).join("\n")}
  workflow_dispatch:
    inputs:
      version:
        description: Release version without the leading v
        type: string
        required: true
permissions:
  contents: read
jobs:
  sign:
    if: github.event_name != 'pull_request'
    runs-on: ubuntu-latest
    timeout-minutes: 30
    environment: \${{ inputs.nightly && 'nightly' || 'release' }}
    env:
      SERVER_RELEASE: \${{ inputs.server-release }}
      WHALESHARK_NIGHTLY_VERSION: \${{ inputs.nightly && inputs.version || '' }}
    steps:`);
});

test("release steps use the same pinned actions as CI and only call repository scripts", () => {
  expect(steps).toHaveLength(14);
  expect(steps[0]).toBe(`uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false`);
  expect(steps[2]).toBe(`uses: actions/setup-java@d1374f8ac74474200d16ef8ecee22c7ae7a51880 # v6.3.0
        with:
          distribution: temurin
          java-version: "21"`);
  expect(steps.slice(3, 5)).toEqual([
    "run: node scripts/check-gradle-wrapper.ts",
    "run: node scripts/android-sdk.ts",
  ]);
  expect(steps[1]).toBe('uses: ./.github/actions/install\n        with:\n          cache: "false"');
  expect(steps[5])
    .toBe(`uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        if: inputs.server-release
        with:
          name: server-release\${{ inputs.nightly && '-nightly' || '' }}
          path: \${{ runner.temp }}/server-release`);
  expect(steps[6]).toBe(
    "run: node scripts/android-release.ts version\n        env:\n          RELEASE_VERSION: ${{ inputs.version }}",
  );
  const commands = [];
  for (const step of steps) {
    const [command, ...options] = step.split("\n");
    expect(options.every((line) => line.startsWith("        "))).toBe(true);
    expect(options.join("\n")).not.toMatch(/\b(?:run|uses|permissions|environment):/);
    if (command.startsWith("uses: ")) {
      if (command !== "uses: ./.github/actions/install") {
        expect(command).toMatch(/^uses: actions\/[\w-]+@[a-f0-9]{40} # v[\d.]+$/);
      }
      if (command.includes("download-artifact"))
        expect(readFileSync(".github/workflows/release-build.yml", "utf8")).toContain(command);
      else expect(ci + prepare).toContain(command);
    } else {
      expect(command).toMatch(/^run: node scripts\/[\w-]+\.ts(?: [\w./-]+)*$/);
      commands.push(command.slice("run: node scripts/".length));
    }
  }
  expect(commands).toEqual([
    "check-gradle-wrapper.ts",
    "android-sdk.ts",
    "android-release.ts version",
    "android-release.ts keystore",
    "android-release.ts build",
    "verify-apk.ts apps/android/app/build/outputs/apk/release/app-release.apk",
    "android-release.ts package",
    "android-release.ts clean",
  ]);
  expect(steps.at(-1)).toBe("run: node scripts/android-release.ts clean\n        if: always()");
});

test("only the keystore and Gradle steps receive signing secrets, each by name", () => {
  const withSecrets = (command: string, names: string[]) =>
    [
      `run: node scripts/android-release.ts ${command}`,
      "        env:",
      ...names.map((name) => `          ${name}: \${{ secrets.${name} }}`),
    ].join("\n");
  expect(steps.filter((step) => /\bsecrets\b/i.test(step))).toEqual([
    withSecrets("keystore", [stableSecrets[0], nightlySecrets[0]]),
    withSecrets("build", [...stableSecrets.slice(1), ...nightlySecrets.slice(1)]),
  ]);
});

test("only the verified APK, checksum and private mapping are uploaded", () => {
  const name = "whaleshark-android-${{ inputs.version }}";
  const path = "apps/android/app/build/outputs";
  const uploads = steps.filter((step) => step.startsWith("uses: actions/upload-artifact@"));
  expect(steps.slice(-3, -1)).toEqual(uploads);
  for (const step of uploads)
    expect(step.split("\n")[0]).toBe(
      "uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
    );
  expect(
    uploads.map((step) =>
      step
        .split("\n")
        .slice(1)
        .map((line) => line.trim()),
    ),
  ).toEqual([
    [
      "with:",
      `name: ${name}`,
      "path: |",
      `${path}/apk/release/${name}.apk`,
      `${path}/apk/release/${name}.apk.sha256`,
      "retention-days: 30",
      "if-no-files-found: error",
    ],
    [
      "with:",
      `name: ${name}-mapping`,
      `path: ${path}/mapping/release/mapping.txt`,
      "retention-days: 90",
      "if-no-files-found: error",
    ],
  ]);
});

test("the Android check proves signing and always removes its test files", () => {
  expect(ci).toContain(`      - run: node scripts/android-ci.ts release
      - run: node scripts/android-release.ts check
      - run: node scripts/android-release.ts clean
        if: always()`);
});
