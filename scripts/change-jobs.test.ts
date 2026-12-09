import { expect, test } from "vite-plus/test";
import { jobsForPaths } from "./change-jobs.ts";
import { changedPaths } from "./changed-paths.ts";

const all = { lint: true, test: true, build: true };
const none = { lint: false, test: false, build: false };
test("prose-only and empty diffs skip workspace jobs", () => {
  expect(jobsForPaths(["README.md", "apps/web/README.md", "LICENSE"])).toEqual(none);
  expect(jobsForPaths([])).toEqual(none);
});
test("web styling runs lint and build", () => {
  expect(jobsForPaths(["apps/web/src/style.css"])).toEqual({ ...all, test: false });
});
test.each([
  "apps/desktop/src/main.ts",
  "apps/web/src/App.tsx",
  "package.json",
  ".github/workflows/check.yml",
])("%s requires all workspace jobs", (path) => {
  expect(jobsForPaths([path])).toEqual(all);
});
test.each(["", "0".repeat(40), "refs/heads/unresolvable:base"])(
  "a missing base (%s) selects every job",
  (base) => {
    expect(jobsForPaths(changedPaths(base, "HEAD"))).toEqual(all);
  },
);
