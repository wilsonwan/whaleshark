export function jobsForPaths(paths: readonly string[] | undefined) {
  if (!paths)
    return {
      windows: true,
      lint: true,
      test: true,
      build: true,
      bundle: true,
      package: true,
      android: true,
    };
  const jobs = {
    windows: false,
    lint: false,
    test: false,
    build: false,
    bundle: false,
    android: false,
  };
  for (const path of paths) {
    if (path.startsWith("apps/android/")) {
      jobs.android = true;
      jobs.test ||= path === "apps/android/version.txt";
      continue;
    }
    jobs.android ||= affectsAndroid(path);
    if (path.endsWith(".md") || path === "LICENSE") continue;
    jobs.windows ||= affectsWindows(path);
    jobs.lint = true;
    const config =
      !path.startsWith("apps/") || /(?:^|\/)(?:[^/]*config[^/]*|package\.json)$/.test(path);
    jobs.test ||= config || /\.[cm]?tsx?$/.test(path);
    jobs.build ||= config || path.startsWith("apps/");
    jobs.bundle = jobs.build;
  }
  return { ...jobs, package: jobs.build };
}

const androidScripts = new Set([
  "scripts/verify-apk.ts",
  "scripts/apk-certificate.ts",
  "scripts/release-version.ts",
  "scripts/check-gradle-wrapper.ts",
  "scripts/gradle-wrapper-check.ts",
  "scripts/gradle-wrapper-check.test.ts",
]);

function affectsAndroid(path: string) {
  return (
    path.startsWith("packages/protocol/src/") ||
    path.startsWith("packages/server-release/src/") ||
    path === "apps/web/src/theme/tokens.css" ||
    path === ".node-version" ||
    path === ".github/workflows/check.yml" ||
    path === ".github/workflows/android-release.yml" ||
    path.startsWith(".github/actions/install/") ||
    path.startsWith("scripts/android-") ||
    androidScripts.has(path)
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
