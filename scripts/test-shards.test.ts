import { execFileSync } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { expect, test } from "vite-plus/test";
import config from "../vite.config.ts";
import { load } from "./repository-yaml.ts";
import {
  assignShards,
  ciMaxWorkers,
  comparePaths,
  deepGroup,
  discoverDeepTestFiles,
  discoverTestFiles,
  inOrderOf,
  loadDurations,
  loadingMs,
  longestFirst,
  medianDuration,
  normalizeTestPath,
  parseDurationsFromLog,
  parseShardSpec,
  resolveCiMaxWorkers,
  resolveWeights,
  shardTotals,
  testGroupVariable,
  testJobCount,
  updateDurationsFromLog,
} from "./test-shards.ts";

test("page tests run first and never beside the others, which start servers and programs", () => {
  const order = Object.fromEntries(
    config.test!.projects!.map((project) => {
      const { name, sequence } = (project as { test: { name: string; sequence: object } }).test;
      return [name, sequence];
    }),
  );
  expect(order).toEqual({ dom: { groupOrder: 0 }, node: { groupOrder: 1 } });
});

const checkJobs = (
  load(readFileSync(".github/workflows/check.yml", "utf8")) as {
    jobs: Record<string, { name: string; if?: string; steps?: { run?: string }[] }>;
  }
).jobs;

/** Each job of the pull request checks that runs `pnpm test`, with the files its command selects. */
function testJobs(files: readonly string[]) {
  return Object.values(checkJobs).flatMap(({ name, if: condition, steps = [] }) =>
    steps
      .filter(({ run }) => /^pnpm test( |$)/.test(run ?? ""))
      .map(({ run }) => {
        const args = run!.split(" ").slice(2);
        expect(args).toEqual([expect.stringMatching(/^--shard=\d+\/\d+$/)]);
        const { index, count } = parseShardSpec(args[0]!.slice("--shard=".length));
        return {
          name,
          condition,
          files: assignShards(files, loadDurations(), count)[index - 1]!,
        };
      }),
  );
}

test("ten jobs share the tests", () => {
  const jobs = testJobs(discoverTestFiles());
  expect(jobs.map(({ name }) => name)).toEqual([
    "Tests: 1 of 10",
    "Tests: 2 of 10",
    "Tests: 3 of 10",
    "Tests: 4 of 10",
    "Tests: 5 of 10",
    "Tests: 6 of 10",
    "Tests: 7 of 10",
    "Tests: 8 of 10",
    "Tests: 9 of 10",
    "Tests: 10 of 10",
  ]);
  for (const { condition, files } of jobs) {
    expect(condition).toBe("needs.changes.outputs.test == 'true'");
    expect(files.length).toBeGreaterThan(0);
  }
});

test("only Windows omits POSIX tests from ordinary discovery and its shards", () => {
  const all = discoverTestFiles(process.cwd(), "linux");
  expect(discoverTestFiles(process.cwd(), "darwin")).toEqual(all);
  expect(all).toContain("apps/server/src/data-dir.posix.test.ts");
  expect(all).toContain("apps/server/src/data-dir.test.ts");
  const windows = discoverTestFiles(process.cwd(), "win32");
  expect(windows).toEqual(all.filter((file) => !file.endsWith(".posix.test.ts")));
  for (const files of [all, windows])
    expect(assignShards(files, {}, testJobCount).flat().sort(comparePaths)).toEqual(files);
});

test("every test file runs in exactly one job or in the second group, also a new file in a new folder", () => {
  const files = discoverTestFiles(process.cwd(), "linux");
  const inRepository = globSync("**/*.test.{ts,tsx}", {
    exclude: ["**/node_modules/**", "**/dist/**", "scripts/lint/fixtures/**"],
  }).map((file) => normalizeTestPath(file));
  const second = discoverDeepTestFiles();
  expect([...files, ...second].sort(comparePaths)).toEqual(inRepository.sort(comparePaths));

  const all = [
    ...files,
    "apps/server/src/new-folder/new.test.ts",
    "apps/web/src/new-folder/new.dom.test.tsx",
    "apps/server-tools/src/new.test.ts",
    "apps/new-app/src/new.test.ts",
    "packages/new-package/src/new.test.ts",
    "scripts/new-folder/new.test.ts",
    "tests/new-folder/new.test.ts",
  ];
  expect(
    testJobs(all)
      .flatMap((job) => job.files)
      .sort(comparePaths),
  ).toEqual(all.sort(comparePaths));
});

function filesOfVitest(args: readonly string[], env: NodeJS.ProcessEnv = {}): string[] {
  const listed = execFileSync(
    process.execPath,
    [resolve("node_modules/vite-plus/bin/vp"), "test", "list", "--filesOnly", ...args],
    { encoding: "utf8", env: { ...process.env, ...env } },
  );
  return stripVTControlCharacters(listed)
    .split("\n")
    .flatMap((line) => /(?:^|\s)(\S+\.test\.tsx?)$/.exec(line.trim())?.[1] ?? [])
    .sort(comparePaths);
}

test("Vitest selects the files of a job", () => {
  const expected = assignShards(discoverTestFiles(), loadDurations(), testJobCount)[1]!;
  expect(filesOfVitest(["--shard=2/10"])).toEqual(expected.sort(comparePaths));
});

test("Vitest selects the files of the second group", () => {
  const second = discoverDeepTestFiles();
  expect(second).not.toEqual([]);
  expect(filesOfVitest([], { [testGroupVariable]: deepGroup })).toEqual(second);
});

test("files that run in two projects both keep the order of the paths", () => {
  const items = ["node b", "dom a", "node a", "node c"];
  expect(inOrderOf(["a", "b"], items, (item) => item.at(-1)!)).toEqual([
    "dom a",
    "node a",
    "node b",
  ]);
});

test("the longest files start first, and loading a page counts", () => {
  const files = ["apps/web/src/a.test.ts", "apps/web/src/b.dom.test.tsx", "tests/c.test.ts"];
  const durations = { [files[0]!]: 1000, [files[1]!]: 10, [files[2]!]: 9000 };
  expect(longestFirst(files, durations)).toEqual([files[2], files[1], files[0]]);
});

test("committed duration table knows at least three in four test files", () => {
  const files = discoverTestFiles();
  const durations = loadDurations();
  const known = files.filter((file) => Object.hasOwn(durations, file));
  expect(
    known.length / files.length,
    "Without times the jobs are uneven. Give the logs of the test jobs to scripts/test-shard.ts.",
  ).toBeGreaterThan(0.75);
});

test("committed duration table balances the jobs within 5%", () => {
  const durations = loadDurations();
  const shards = assignShards(discoverTestFiles(), durations, testJobCount);
  const totals = shardTotals(shards, durations);
  expect(totals).toHaveLength(testJobCount);
  expect(Math.min(...totals)).toBeGreaterThan(0);
  expect(1 - Math.min(...totals) / Math.max(...totals)).toBeLessThan(0.05);
});

test("unknown files use the median and removed or renamed table entries are ignored", () => {
  const durations = {
    "a.test.ts": 100,
    "b.test.ts": 500,
    "c.test.ts": 900,
    "removed.test.ts": 999_999,
  };
  const files = ["a.test.ts", "b.test.ts", "c.test.ts", "renamed.test.ts"];
  const weights = resolveWeights(files, durations);
  expect(weights.has("removed.test.ts")).toBe(false);
  expect(weights.get("renamed.test.ts")).toBe(weights.get("b.test.ts"));
  expect(medianDuration([100, 500, 900])).toBe(500);
  expect(medianDuration([100, 300, 700, 900])).toBe(500);
  expect(medianDuration([])).toBe(1);

  const shards = assignShards(files, durations, 2);
  expect(shards).toEqual([
    ["c.test.ts", "a.test.ts"],
    ["b.test.ts", "renamed.test.ts"],
  ]);
  const total = 1000 + 2 * loadingMs.node;
  expect(shardTotals(shards, durations)).toEqual([total, total]);
});

test("shard assignment is deterministic regardless of input file order", () => {
  const durations = {
    "a.test.ts": 400,
    "b.test.ts": 400,
    "c.test.ts": 200,
    "d.test.ts": 200,
    "e.test.ts": 100,
  };
  const forward = assignShards(
    ["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts", "e.test.ts"],
    durations,
    2,
  );
  const reversed = assignShards(
    ["e.test.ts", "d.test.ts", "c.test.ts", "b.test.ts", "a.test.ts"],
    durations,
    2,
  );
  expect(reversed).toEqual(forward);
});

test("parses durations from Vitest and GitHub Actions logs and updates the table", ({
  onTestFinished,
}) => {
  const log = [
    "test (1)\tRun pnpm test\t2026-12-12T23:56:45Z  ^[[32m✓^[[39m ^[[30m^[[45m dom ^[[49m^[[39m apps/desktop/src/smoke-page.dom.test.ts ^[[2m(^[[22m^[[2m37 tests^[[22m^[[2m)^[[22m^[[32m 288^[[2mms^[[22m^[[39m",
    " \u001b[32m✓\u001b[39m  node  apps/server/src/codex-server.test.ts (12 tests | 1 skipped) 352.77s",
    " ✓  node  scripts/single.test.ts (1 test) 42ms",
    "   ✓ individual slow test 1473ms",
  ].join("\n");

  expect(parseDurationsFromLog(log)).toEqual({
    "apps/desktop/src/smoke-page.dom.test.ts": 288,
    "apps/server/src/codex-server.test.ts": 352770,
    "scripts/single.test.ts": 42,
  });

  const dir = mkdtempSync(join(tmpdir(), "ws-shards-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const tablePath = join(dir, "durations.json");
  const logPath = join(dir, "run.log");
  writeFileSync(logPath, log);

  expect(() => updateDurationsFromLog("no durations here", tablePath)).toThrow(
    /No Vitest file durations/,
  );

  execFileSync(
    process.execPath,
    [resolve("scripts/test-shard.ts"), "update", "--out", tablePath, logPath],
    { encoding: "utf8" },
  );
  expect(JSON.parse(readFileSync(tablePath, "utf8"))).toEqual({
    "apps/desktop/src/smoke-page.dom.test.ts": 288,
    "apps/server/src/codex-server.test.ts": 352770,
    "scripts/single.test.ts": 42,
  });

  const shardOne = execFileSync(process.execPath, [resolve("scripts/test-shard.ts"), "1/2"], {
    encoding: "utf8",
  })
    .trim()
    .split("\n");
  const shardTwo = execFileSync(process.execPath, [resolve("scripts/test-shard.ts"), "2/2"], {
    encoding: "utf8",
  })
    .trim()
    .split("\n");
  expect(shardOne.length + shardTwo.length).toBe(discoverTestFiles().length);
  expect(new Set([...shardOne, ...shardTwo]).size).toBe(discoverTestFiles().length);
});

test("shard spec validation and CI worker override rules", () => {
  expect(parseShardSpec("1/2")).toEqual({ index: 1, count: 2 });
  for (const invalid of ["0/2", "3/2", "1/0", "1", "a/b"]) {
    expect(() => parseShardSpec(invalid)).toThrow(/Invalid shard/);
  }
  expect(() => assignShards(["a.test.ts"], {}, 0)).toThrow(/positive integer/);

  expect(resolveCiMaxWorkers({})).toBeUndefined();
  expect(resolveCiMaxWorkers({ CI: "false" })).toBeUndefined();
  expect(resolveCiMaxWorkers({ CI: "true" })).toBe(ciMaxWorkers);
  expect(resolveCiMaxWorkers({ CI: "true", VITEST_MAX_WORKERS: "8" })).toBeUndefined();
});
