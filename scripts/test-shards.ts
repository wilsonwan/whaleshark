import { globSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";

export const testFilePatterns = [
  "scripts/**/*.test.ts",
  "apps/*/src/**/*.test.{ts,tsx}",
  "packages/*/src/**/*.test.ts",
  "tests/**/*.test.ts",
] as const;

export const testAreas = ["server", "web", "rest"] as const;
export type TestArea = (typeof testAreas)[number];

/** How many jobs of the pull request checks share the server's tests. */
export const serverShards = 3;

export const defaultDurationsPath = "scripts/test-durations.json";

// GitHub-hosted Ubuntu runners have 4 CPUs; Vitest defaults to 3 workers there.
export const ciMaxWorkers = 4;

export function resolveCiMaxWorkers(env: NodeJS.ProcessEnv): number | undefined {
  if (!env.CI || env.CI === "false" || env.VITEST_MAX_WORKERS) return undefined;
  return ciMaxWorkers;
}

export type DurationTable = Record<string, number>;

const caretAnsiPattern = /\^\[\[[0-9;]*m/g;
const testFileLinePattern =
  /✓\s+(?:node|dom)\s+(\S+)\s+\(\d+ tests?(?:\s+\|\s+[^)]+)?\)\s+(\d+(?:\.\d+)?)(ms|s)\b/;

export function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function normalizeTestPath(filePath: string, root = process.cwd()): string {
  const rel = isAbsolute(filePath) ? relative(root, filePath) : filePath;
  return rel.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function discoverTestFiles(root = process.cwd()): string[] {
  const files = globSync([...testFilePatterns], { cwd: root }).map((file) =>
    normalizeTestPath(file, root),
  );
  return [...new Set(files)].sort(comparePaths);
}

/** The area of a test file, by its folder. A folder without its own area belongs to the rest. */
export function testArea(file: string): TestArea {
  if (file.startsWith("apps/server/")) return "server";
  if (file.startsWith("apps/web/")) return "web";
  return "rest";
}

export function parseTestArea(value: string): TestArea {
  const area = testAreas.find((name) => name === value);
  if (!area) throw new Error(`Invalid area "${value}"; expected ${testAreas.join(", ")}.`);
  return area;
}

/** Splits `--area=<area>` from the arguments that go to Vitest. */
export function takeArea(args: readonly string[]): { area?: TestArea; rest: string[] } {
  const flag = "--area=";
  const found = args.findLast((arg) => arg.startsWith(flag));
  const rest = args.filter((arg) => !arg.startsWith(flag));
  return found ? { area: parseTestArea(found.slice(flag.length)), rest } : { rest };
}

export function filesInArea(files: readonly string[], area: TestArea): string[] {
  return files.filter((file) => testArea(file) === area);
}

export function parseShardSpec(spec: string): { index: number; count: number } {
  const match = /^(\d+)\/(\d+)$/.exec(spec.trim());
  if (!match) throw new Error(`Invalid shard "${spec}"; expected "<index>/<count>".`);
  const index = Number(match[1]);
  const count = Number(match[2]);
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    !Number.isSafeInteger(index) ||
    index < 1 ||
    index > count
  ) {
    throw new Error(`Invalid shard "${spec}"; index must be between 1 and count.`);
  }
  return { index, count };
}

export function loadDurations(tablePath = defaultDurationsPath): DurationTable {
  const raw: unknown = JSON.parse(readFileSync(tablePath, "utf8"));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Expected a JSON object in ${tablePath}.`);
  }
  const table: DurationTable = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      table[normalizeTestPath(key)] = value;
    }
  }
  return table;
}

export function medianDuration(values: readonly number[]): number {
  if (values.length === 0) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export function resolveWeights(
  files: readonly string[],
  durations: Readonly<DurationTable>,
): Map<string, number> {
  const unique = [...new Set(files.map((file) => normalizeTestPath(file)))].sort(comparePaths);
  const known: number[] = [];
  for (const file of unique) {
    if (Object.hasOwn(durations, file)) {
      const value = durations[file];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) known.push(value);
    }
  }
  const fallback = medianDuration(known);
  const weights = new Map<string, number>();
  for (const file of unique) {
    const value = Object.hasOwn(durations, file) ? durations[file] : undefined;
    weights.set(
      file,
      typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback,
    );
  }
  return weights;
}

export function assignShards(
  files: readonly string[],
  durations: Readonly<DurationTable>,
  shardCount: number,
): string[][] {
  if (!Number.isInteger(shardCount) || shardCount < 1) {
    throw new Error(`Shard count must be a positive integer, got ${shardCount}.`);
  }
  const weights = resolveWeights(files, durations);
  const ordered = [...weights.keys()].sort((a, b) => {
    const diff = weights.get(b)! - weights.get(a)!;
    return diff !== 0 ? diff : comparePaths(a, b);
  });
  const shards = Array.from({ length: shardCount }, () => ({ total: 0, files: [] as string[] }));
  for (const file of ordered) {
    let target = shards[0]!;
    for (let i = 1; i < shards.length; i++) {
      if (shards[i]!.total < target.total) target = shards[i]!;
    }
    target.files.push(file);
    target.total += weights.get(file)!;
  }
  return shards.map((shard) => shard.files);
}

export function shardTotals(
  shards: readonly (readonly string[])[],
  durations: Readonly<DurationTable>,
): number[] {
  const allFiles = shards.flat();
  const weights = resolveWeights(allFiles, durations);
  return shards.map((shard) =>
    shard.reduce((sum, file) => sum + (weights.get(normalizeTestPath(file)) ?? 0), 0),
  );
}

export function parseDurationsFromLog(text: string): DurationTable {
  const entries = new Map<string, number>();
  for (const rawLine of text.replaceAll("\r\n", "\n").split("\n")) {
    const line = stripVTControlCharacters(rawLine).replace(caretAnsiPattern, "");
    const match = testFileLinePattern.exec(line);
    if (!match) continue;
    const file = normalizeTestPath(match[1]!);
    const amount = Number(match[2]);
    const ms = match[3] === "s" ? Math.round(amount * 1000) : Math.round(amount);
    if (Number.isFinite(ms) && ms >= 0) entries.set(file, ms);
  }
  const sorted: DurationTable = {};
  for (const key of [...entries.keys()].sort(comparePaths)) {
    sorted[key] = entries.get(key)!;
  }
  return sorted;
}

export function formatDurationsTable(durations: Readonly<DurationTable>): string {
  const sorted: DurationTable = {};
  for (const key of Object.keys(durations).sort(comparePaths)) {
    const value = durations[key]!;
    if (Number.isFinite(value) && value >= 0) sorted[key] = Math.round(value);
  }
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

export function updateDurationsFromLog(
  logText: string,
  tablePath = defaultDurationsPath,
): DurationTable {
  const parsed = parseDurationsFromLog(logText);
  if (Object.keys(parsed).length === 0) {
    throw new Error("No Vitest file durations were found in the supplied log.");
  }
  writeFileSync(resolve(tablePath), formatDurationsTable(parsed));
  return parsed;
}
