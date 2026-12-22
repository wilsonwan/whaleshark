import { execFileSync } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { expect, test } from "vite-plus/test";
import { load } from "./repository-yaml.ts";
import {
  assignShards,
  ciMaxWorkers,
  comparePaths,
  discoverTestFiles,
  filesInArea,
  loadDurations,
  medianDuration,
  normalizeTestPath,
  parseDurationsFromLog,
  parseShardSpec,
  resolveCiMaxWorkers,
  resolveWeights,
  serverShards,
  shardTotals,
  takeArea,
  updateDurationsFromLog,
} from "./test-shards.ts";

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
        const { area, rest } = takeArea(run!.split(" ").slice(2));
        const chosen = area ? filesInArea(files, area) : files;
        if (rest.length === 0) return { name, condition, files: chosen };
        expect(rest).toEqual([expect.stringMatching(/^--shard=\d+\/\d+$/)]);
        const { index, count } = parseShardSpec(rest[0]!.slice("--shard=".length));
        return {
          name,
          condition,
          files: assignShards(chosen, loadDurations(), count)[index - 1]!,
        };
      }),
  );
}

test("five jobs share the tests by area", () => {
  const jobs = testJobs(discoverTestFiles());
  expect(jobs.map(({ name }) => name)).toEqual([
    "Tests: server 1 of 3",
    "Tests: server 2 of 3",
    "Tests: server 3 of 3",
    "Tests: web",
    "Tests: desktop, scripts and packages",
  ]);
  for (const { condition, files } of jobs) {
    expect(condition).toBe("needs.changes.outputs.test == 'true'");
    expect(files.length).toBeGreaterThan(0);
  }
});

test("every test file runs in exactly one job, also a new file in a new folder", () => {
  const files = discoverTestFiles();
  const inRepository = globSync("**/*.test.{ts,tsx}", {
    exclude: ["**/node_modules/**", "**/dist/**", "scripts/lint/fixtures/**"],
  }).map((file) => normalizeTestPath(file));
  expect(files).toEqual(inRepository.sort(comparePaths));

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

test("Vitest selects the files of an area", () => {
  const listed = execFileSync(
    process.execPath,
    [resolve("node_modules/vite-plus/bin/vp"), "test", "list", "--filesOnly"],
    { encoding: "utf8", env: { ...process.env, WHALESHARK_TEST_AREA: "rest" } },
  );
  const files = stripVTControlCharacters(listed)
    .split("\n")
    .flatMap((line) => /(?:^|\s)(\S+\.test\.tsx?)$/.exec(line.trim())?.[1] ?? []);
  expect(files.sort(comparePaths)).toEqual(filesInArea(discoverTestFiles(), "rest"));
});

test("an area is taken from the arguments and must be known", () => {
  expect(takeArea(["--area=server", "--shard=1/3"])).toEqual({
    area: "server",
    rest: ["--shard=1/3"],
  });
  expect(takeArea(["file.test.ts"])).toEqual({ rest: ["file.test.ts"] });
  expect(() => takeArea(["--area=desktop"])).toThrow("expected server, web, rest");
});

test("committed duration table balances the server shards within 5%", () => {
  const durations = loadDurations();
  const shards = assignShards(filesInArea(discoverTestFiles(), "server"), durations, serverShards);
  const totals = shardTotals(shards, durations);
  expect(totals).toHaveLength(3);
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
  expect(weights.get("renamed.test.ts")).toBe(500);
  expect(medianDuration([100, 500, 900])).toBe(500);
  expect(medianDuration([100, 300, 700, 900])).toBe(500);
  expect(medianDuration([])).toBe(1);

  const shards = assignShards(files, durations, 2);
  expect(shards).toEqual([
    ["c.test.ts", "a.test.ts"],
    ["b.test.ts", "renamed.test.ts"],
  ]);
  expect(shardTotals(shards, durations)).toEqual([1000, 1000]);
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
