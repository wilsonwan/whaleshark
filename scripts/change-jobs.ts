export interface PathJobs {
  windows: boolean;
  wsl: boolean;
  lint: boolean;
  test: boolean;
  build: boolean;
  bundle: boolean;
  package: boolean;
  android: boolean;
  release: boolean;
  way: boolean;
}

export const eventOf = (env: NodeJS.ProcessEnv) => ({
  pullRequest: env.GITHUB_EVENT_NAME === "pull_request",
});

/** Only a pull request rehearses the release, and that builds and checks the phone app's release too. */
export function mergedJobFlags(jobs: PathJobs, { pullRequest }: { pullRequest: boolean }) {
  const rehearsed = pullRequest && jobs.release;
  return {
    ...jobs,
    android_release: jobs.android && !rehearsed,
    build_job: jobs.lint || jobs.build,
    package_job: jobs.package || jobs.bundle,
    bundle_only: jobs.bundle && !jobs.package,
  };
}

export function jobsForPaths(paths: readonly string[] | undefined): PathJobs {
  if (!paths)
    return {
      windows: true,
      wsl: true,
      lint: true,
      test: true,
      build: true,
      bundle: true,
      package: true,
      android: true,
      release: true,
      way: true,
    };
  const jobs = {
    windows: false,
    wsl: false,
    lint: false,
    test: false,
    build: false,
    bundle: false,
    android: false,
    release: false,
    way: false,
  };
  for (const path of paths) {
    jobs.release ||= affectsRelease(path);
    jobs.way ||= affectsWay(path);
    if (path.startsWith("apps/guest-way/")) {
      const read = path.endsWith(".json");
      jobs.lint ||= read;
      jobs.test ||= read;
      continue;
    }
    if (path.startsWith("apps/android/")) {
      jobs.android = true;
      jobs.test ||= path === "apps/android/version.txt";
      continue;
    }
    jobs.android ||= affectsAndroid(path);
    if (path.endsWith(".md") || path === "LICENSE") continue;
    jobs.windows ||= affectsWindows(path);
    jobs.wsl ||= affectsWsl(path);
    jobs.lint = true;
    const config =
      !path.startsWith("apps/") || /(?:^|\/)(?:[^/]*config[^/]*|package\.json)$/.test(path);
    jobs.test ||= config || /\.[cm]?tsx?$/.test(path);
    jobs.build ||= config || path.startsWith("apps/");
    jobs.bundle = jobs.build;
  }
  return { ...jobs, package: jobs.build };
}

/** What builds, tests and checks the program that connects guest links to Tailscale. */
function affectsWay(path: string) {
  return (
    path.startsWith("apps/guest-way/") ||
    /^scripts\/(guest-way|node-runtime|licences\/go-modules)/.test(path) ||
    path === "package.json" ||
    path === ".github/workflows/check.yml"
  );
}

function releaseInput(path: string) {
  return (
    /^(?:package\.json|pnpm-(?:workspace|lock)\.yaml|\.node-version|\.npmrc)$/.test(path) ||
    /^apps\/(desktop|server)\/package\.json$/.test(path) ||
    /^\.github\/workflows\/(check|release|release-build|android-release|nightly)\.yml$/.test(
      path,
    ) ||
    /^\.github\/actions\/(android|install)\//.test(path) ||
    /^scripts\/.*(release|nightly|set-version|signing|apk|android-setup|android-bounded-read)/.test(
      path,
    ) ||
    path.startsWith("packages/server-release/") ||
    path === "packages/protocol/src/server-version.ts"
  );
}

function affectsRelease(path: string) {
  return (
    releaseInput(path) ||
    path === "apps/desktop/askpass.json" ||
    path === "scripts/windows-helper.ts" ||
    path === "apps/android/app/src/main/AndroidManifest.xml" ||
    path === "apps/desktop/src/carried-server.ts" ||
    /^scripts\/.*(package|bundle|guest-way|node-runtime|server-tarball|windows-build-id|askpass|android-sdk|gradle-wrapper|allow-electron-userns|change-jobs|changed-paths|changes)/.test(
      path,
    ) ||
    /^apps\/android\/(version\.txt|(?:nightly-)?signing-certificate\.txt|app\/src\/nightly\/.*|gradle\/.*|gradlew(?:\.bat)?|.*(?:\.gradle\.kts|gradle\.properties|\.pro)$)/.test(
      path,
    ) ||
    /^apps\/desktop\/((?:release|nightly)-key\.pub|assets\/|src\/(update\/|packager|bounded-file|setup\/release))/.test(
      path,
    ) ||
    /^apps\/server\/(node-runtime\.json|src\/bundle\/)/.test(path) ||
    /^(?:apps\/(?:desktop|server|web)\/)?(?:vite\.config\.ts|tsconfig[^/]*\.json|package\.json)$/.test(
      path,
    ) ||
    /^packages\/(?:protocol|server-release)\/package\.json$/.test(path)
  );
}

const androidInputs = new Set([
  "scripts/check-gradle-wrapper.ts",
  "scripts/gradle-wrapper-check.ts",
  "scripts/gradle-wrapper-check.test.ts",
  "apps/desktop/release-key.pub",
  "apps/desktop/nightly-key.pub",
  "apps/desktop/src/update/signature.ts",
  "apps/desktop/src/update/signed-list.ts",
  "apps/server/src/phones/authorized-keys-cases.json",
  "apps/web/package.json",
  "apps/web/src/files/left-out-cases.json",
  "apps/web/src/new-session/pi.svg",
  "apps/web/src/schedules/sentence-examples.json",
  "apps/web/src/schedules/template-list.ts",
  "apps/web/src/theme/colours.ts",
]);

function affectsAndroid(path: string) {
  return (
    path.startsWith("packages/protocol/src/") ||
    releaseInput(path) ||
    path === "apps/web/src/theme/tokens.css" ||
    path.startsWith("scripts/android-") ||
    path.startsWith("scripts/licences/") ||
    path === "apps/web/src/licences/list.ts" ||
    /^apps\/(?:web|server)\/src\/(?:saved-settings|other-computers)\//.test(path) ||
    /^tests\/(?:android-settings|android-computers|phone-commands|person-computers|saved-settings-app|desktop-support)/.test(
      path,
    ) ||
    androidInputs.has(path)
  );
}

/** What sets up, reaches or holds the server in WSL, and how that server is packed and run. */
function affectsWsl(path: string) {
  return (
    /^apps\/desktop\/src\/(wsl|setup|ssh)\//.test(path) ||
    /^apps\/desktop\/src\/(platform|server-connection|server-state|update\/requests)\.ts$/.test(
      path,
    ) ||
    /^apps\/server\/(node-runtime\.json|package\.json|src\/bundle\/|src\/(attach|cli|hold|main|service)\.ts$)/.test(
      path,
    ) ||
    /^apps\/desktop\/src\/browser\/(endpoint|streams)\.ts$/.test(path) ||
    /^apps\/server\/src\/(phones\/|port-forwards\.ts$)/.test(path) ||
    /^packages\/(server-release|ways)\/src\//.test(path) ||
    /^scripts\/(build-wsl|test-wsl|wsl-|server-bundle|node-runtime)/.test(path) ||
    path === ".github/workflows/check.yml" ||
    path === "pnpm-lock.yaml"
  );
}

function affectsWindows(path: string) {
  return (
    path.startsWith("apps/desktop/") ||
    /^apps\/web\/src\/(desktop|connection|machines|settings)\//.test(path) ||
    path === "apps/web/src/App.tsx" ||
    path === "apps/web/package.json" ||
    path === "apps/web/src/test/dom-setup.ts" ||
    path.startsWith("packages/") ||
    path.startsWith(".github/") ||
    /^(scripts|tests)\/.*(windows|askpass|desktop-setup|change-jobs|changed-paths|changes)/.test(
      path,
    ) ||
    (/^(package\.json|pnpm-.*\.yaml|\.node-version|\.npmrc|.*config[^/]*\.(ts|json))$/.test(path) &&
      !path.includes("/"))
  );
}
