import { expect, test } from "vite-plus/test";
import {
  areaOf,
  areaTotals,
  coverageDrops,
  formatReport,
  parseJsonReporter,
  parseReportArgs,
  type TestReport,
} from "./test-report-summary.ts";

const root = "/repo";

test("a file's time runs from its start to its end, with its test count and line count", () => {
  const output = JSON.stringify({
    testResults: [
      {
        name: "/repo/apps/server/src/a.test.ts",
        startTime: 1000,
        endTime: 3500,
        assertionResults: [{}, {}, {}],
      },
      { name: "/repo/scripts/b.test.ts", startTime: 10, endTime: 10, assertionResults: [] },
    ],
  });
  const lines: Record<string, number> = { "apps/server/src/a.test.ts": 42, "scripts/b.test.ts": 7 };
  expect(parseJsonReporter(output, root, (path) => lines[path] ?? -1)).toEqual([
    { path: "apps/server/src/a.test.ts", seconds: 2.5, tests: 3, lines: 42 },
    { path: "scripts/b.test.ts", seconds: 0, tests: 0, lines: 7 },
  ]);
});

test("an area is the app or package, or the top folder elsewhere", () => {
  expect(areaOf("apps/server/src/x.test.ts")).toBe("apps/server");
  expect(areaOf("packages/protocol/src/x.test.ts")).toBe("packages/protocol");
  expect(areaOf("scripts/x.test.ts")).toBe("scripts");
  expect(areaOf("tests/x.test.ts")).toBe("tests");
});

test("area totals add up their files and come slowest first", () => {
  const totals = areaTotals([
    { path: "scripts/a.test.ts", seconds: 1, tests: 2, lines: 10 },
    { path: "apps/web/src/b.test.ts", seconds: 3, tests: 1, lines: 5 },
    { path: "scripts/c.test.ts", seconds: 4, tests: 3, lines: 20 },
  ]);
  expect(totals).toEqual([
    { area: "scripts", files: 2, tests: 5, seconds: 5, lines: 30 },
    { area: "apps/web", files: 1, tests: 1, seconds: 3, lines: 5 },
  ]);
});

test("a drop of more than ten points, or a file gone from the report, is listed worst first", () => {
  const before = { "a.ts": 90, "b.ts": 80, "c.ts": 70, "d.ts": 60 };
  const after = { "a.ts": 80, "b.ts": 50, "c.ts": 75 };
  expect(coverageDrops(before, after)).toEqual([
    { path: "d.ts", before: 60, after: undefined },
    { path: "b.ts", before: 80, after: 50 },
  ]);
});

test("the report shows totals, the slowest files, the areas and the coverage drops", () => {
  const baseline: TestReport = {
    wallSeconds: 300,
    files: [{ path: "scripts/a.test.ts", seconds: 200, tests: 10, lines: 100 }],
    coverage: { "scripts/a.ts": 90 },
  };
  const report: TestReport = {
    wallSeconds: 100,
    files: [
      { path: "scripts/a.test.ts", seconds: 50, tests: 4, lines: 40 },
      { path: "apps/web/src/b.test.ts", seconds: 70, tests: 1, lines: 5 },
    ],
    coverage: { "scripts/a.ts": 60 },
  };
  const text = formatReport(report, { top: 1, baseline });
  expect(text).toContain("Now:      wall 100.0s, 2 files, 5 tests, 120.0s summed, 45 test lines");
  expect(text).toContain("Baseline: wall 300.0s, 1 files, 10 tests, 200.0s summed, 100 test lines");
  expect(text).toContain(
    "Slowest 1 files:\n   70.0s     1 tests      5 lines  apps/web/src/b.test.ts\n",
  );
  expect(text).toContain("   50.0s    1 files      4 tests      40 lines  scripts");
  expect(text).toContain("Coverage drops over 10 points: 1\n  90.0% ->  60.0%  scripts/a.ts");
});

test("arguments split into report options and the rest, which goes to the test runner", () => {
  expect(
    parseReportArgs(["--coverage", "--top", "5", "--save", "s.json", "--maxWorkers=10"]),
  ).toEqual({ coverage: true, top: 5, save: "s.json", vitestArgs: ["--maxWorkers=10"] });
  expect(parseReportArgs(["--from", "r.json", "--baseline", "b.json", "--", "--top"])).toEqual({
    coverage: false,
    top: 40,
    from: "r.json",
    baseline: "b.json",
    vitestArgs: ["--top"],
  });
  expect(() => parseReportArgs(["--top"])).toThrow("--top needs a value.");
  expect(() => parseReportArgs(["--top", "x"])).toThrow("--top needs a whole number.");
});
