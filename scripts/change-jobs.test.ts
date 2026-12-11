import { expect, test } from "vite-plus/test";
import { jobsForPaths } from "./change-jobs.ts";
import { changedPaths } from "./changed-paths.ts";

const all = { lint: true, test: true, build: true, android: false };
const none = { lint: false, test: false, build: false, android: false };
test("prose-only and empty diffs skip workspace jobs", () => {
  expect(jobsForPaths(["README.md", "apps/web/README.md", "LICENSE"])).toEqual(none);
  expect(jobsForPaths([])).toEqual(none);
});
test("web styling runs lint and build", () => {
  expect(jobsForPaths(["apps/web/src/style.css"])).toEqual({ ...all, test: false });
});
test.each(["apps/desktop/src/main.ts", "apps/web/src/App.tsx", "package.json"])(
  "%s requires all workspace jobs",
  (path) => {
    expect(jobsForPaths([path])).toEqual(all);
  },
);
test("the workflow requires every job", () => {
  expect(jobsForPaths([".github/workflows/check.yml"])).toEqual({ ...all, android: true });
});
test.each(["", "0".repeat(40), "refs/heads/unresolvable:base"])(
  "a missing base (%s) selects every job",
  (base) => {
    expect(jobsForPaths(changedPaths(base, "HEAD"))).toEqual({ ...all, android: true });
  },
);

test.each([
  "apps/android/app/build.gradle.kts",
  "apps/android/README.md",
  "apps/android/version.txt",
])("%s sets only android", (path) => {
  expect(jobsForPaths([path])).toEqual({ ...none, android: true });
});
test("the protocol package's source sets android and test", () => {
  expect(jobsForPaths(["packages/protocol/src/examples.ts"])).toEqual({
    lint: true,
    test: true,
    build: true,
    android: true,
  });
});
test("the tokens set android and the web jobs", () => {
  expect(jobsForPaths(["apps/web/src/theme/tokens.css"])).toEqual({
    ...all,
    test: false,
    android: true,
  });
});
test.each([
  "scripts/android-tokens.ts",
  "scripts/android-sdk.ts",
  "scripts/android-tokens-convert.test.ts",
  "scripts/check-gradle-wrapper.ts",
  "scripts/gradle-wrapper-check.ts",
  "scripts/gradle-wrapper-check.test.ts",
  ".node-version",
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
