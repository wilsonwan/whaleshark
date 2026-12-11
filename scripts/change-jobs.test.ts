import { expect, test } from "vite-plus/test";
import { jobsForPaths } from "./change-jobs.ts";
import { changedPaths } from "./changed-paths.ts";

const all = { lint: true, test: true, build: true, bundle: true };
const none = { lint: false, test: false, build: false, bundle: false };
test("prose-only and empty diffs skip workspace jobs", () => {
  expect(jobsForPaths(["README.md", "apps/web/README.md", "LICENSE"])).toEqual(none);
  expect(jobsForPaths([])).toEqual(none);
});
test("web styling runs lint and build", () => {
  expect(jobsForPaths(["apps/web/src/style.css"])).toEqual({ ...all, test: false, bundle: false });
});
test("the server and the shared packages run the bundle job", () => {
  expect(jobsForPaths(["apps/server/src/main.ts"]).bundle).toBe(true);
  expect(jobsForPaths(["apps/server/node-runtime.json"]).bundle).toBe(true);
  expect(jobsForPaths(["packages/protocol/src/index.ts"]).bundle).toBe(true);
  expect(jobsForPaths(["scripts/bundle-server.ts"]).bundle).toBe(true);
});
test("server prose runs no job", () => {
  expect(jobsForPaths(["apps/server/README.md"])).toEqual(none);
});
test.each(["apps/desktop/src/main.ts", "apps/web/src/App.tsx"])(
  "%s requires every workspace job but the bundle",
  (path) => {
    expect(jobsForPaths([path])).toEqual({ ...all, bundle: false });
  },
);
test.each(["apps/server/src/main.ts", "package.json", ".github/workflows/check.yml"])(
  "%s requires all workspace jobs",
  (path) => {
    expect(jobsForPaths([path])).toEqual(all);
  },
);
test.each(["", "0".repeat(40), "refs/heads/unresolvable:base"])(
  "a missing base (%s) selects every job",
  (base) => {
    expect(jobsForPaths(changedPaths(base, "HEAD"))).toEqual(all);
  },
);
