export function jobsForPaths(paths: readonly string[] | undefined) {
  if (!paths)
    return { lint: true, test: true, build: true, bundle: true, package: true, android: true };
  const jobs = { lint: false, test: false, build: false, bundle: false, android: false };
  for (const path of paths) {
    if (path.startsWith("apps/android/")) {
      jobs.android = true;
      jobs.test ||= path === "apps/android/version.txt";
      continue;
    }
    jobs.android ||= affectsAndroid(path);
    if (path.endsWith(".md") || path === "LICENSE") continue;
    jobs.lint = true;
    const config =
      !path.startsWith("apps/") || /(?:^|\/)(?:[^/]*config[^/]*|package\.json)$/.test(path);
    jobs.test ||= config || /\.[cm]?tsx?$/.test(path);
    jobs.build ||= config || path.startsWith("apps/");
    jobs.bundle ||= config || path.startsWith("apps/server/");
  }
  return { ...jobs, package: jobs.build || jobs.bundle };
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
    path === "apps/web/src/theme/tokens.css" ||
    path === ".node-version" ||
    path === ".github/workflows/check.yml" ||
    path === ".github/workflows/android-release.yml" ||
    path.startsWith(".github/actions/install/") ||
    path.startsWith("scripts/android-") ||
    androidScripts.has(path)
  );
}
