import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vite-plus/test";
import {
  assignShards,
  ciMaxWorkers,
  discoverTestFiles,
  loadDurations,
  medianDuration,
  parseDurationsFromLog,
  parseShardSpec,
  resolveCiMaxWorkers,
  resolveWeights,
  shardTotals,
  updateDurationsFromLog,
} from "./test-shards.ts";

test("every real test file runs in exactly one shard, including files added after the table", () => {
  const realFiles = discoverTestFiles();
  expect(realFiles.length).toBeGreaterThan(100);
  const durations = loadDurations();
  const added = [
    "apps/server/src/added-after-table.test.ts",
    "apps/web/src/added-after-table.dom.test.tsx",
    "scripts/added-after-table.test.ts",
  ];
  const withAdded = [...realFiles, ...added];

  for (const files of [realFiles, withAdded]) {
    const shards = assignShards(files, durations, 2);
    expect(shards).toHaveLength(2);
    const seen = new Map<string, number>();
    for (const shard of shards) {
      for (const file of shard) seen.set(file, (seen.get(file) ?? 0) + 1);
    }
    expect(seen.size).toBe(files.length);
    for (const file of files) {
      expect(seen.get(file)).toBe(1);
    }
  }
});

test("committed duration table balances the two shards within 5%", () => {
  const realFiles = discoverTestFiles();
  const durations = loadDurations();
  const shards = assignShards(realFiles, durations, 2);
  const [first = 0, second = 0] = shardTotals(shards, durations);
  expect(first).toBeGreaterThan(0);
  expect(second).toBeGreaterThan(0);
  const spread = Math.abs(first - second) / Math.max(first, second);
  expect(spread).toBeLessThan(0.05);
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
