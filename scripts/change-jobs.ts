export function jobsForPaths(paths: readonly string[] | undefined) {
  if (!paths) return { lint: true, test: true, build: true, bundle: true };
  const jobs = { lint: false, test: false, build: false, bundle: false };
  for (const path of paths) {
    if (path.endsWith(".md") || path === "LICENSE") continue;
    jobs.lint = true;
    const config =
      !path.startsWith("apps/") || /(?:^|\/)(?:[^/]*config[^/]*|package\.json)$/.test(path);
    jobs.test ||= config || /\.[cm]?tsx?$/.test(path);
    jobs.build ||= config || path.startsWith("apps/");
    jobs.bundle ||= config || path.startsWith("apps/server/");
  }
  return jobs;
}
