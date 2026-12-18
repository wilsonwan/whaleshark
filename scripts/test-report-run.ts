import { ChildCoverage, lineCoverage, type IstanbulFile, type V8Script } from "./child-coverage.ts";
import { withCompileCache } from "./test-runner.ts";
import { parseJsonReporter, type TestReport } from "./test-report-summary.ts";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const coverageInclude = ["apps/*/src/**/*.{ts,tsx}", "packages/*/src/**/*.ts", "scripts/**/*.ts"];
const coverageExclude = [
  "**/*.test.{ts,tsx}",
  "**/test/**",
  "**/test-*.ts",
  "**/*stand-in*",
  "scripts/lint/fixtures/**",
];
const settledMs = 1000;

function countLines(root: string, path: string): number {
  const full = join(root, path);
  if (!existsSync(full)) return 0;
  return readFileSync(full, "utf8").split("\n").length;
}

function runVitest(args: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn("pnpm", ["exec", "vp", "test", "run", ...args], {
      stdio: "inherit",
      shell: process.platform === "win32",
      env: { ...process.env, ...env },
    });
    child.once("error", () => resolve(1));
    child.once("exit", (code) => resolve(code ?? 1));
  });
}

function foldChildCoverage(folder: string, coverage: ChildCoverage, all: boolean): void {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (!all && Date.now() - statSync(path).mtimeMs < settledMs) continue;
    try {
      coverage.add((JSON.parse(readFileSync(path, "utf8")) as { result: V8Script[] }).result);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      if (!all) continue;
    }
    rmSync(path);
  }
}

/**
 * Runs the whole suite once and reads back per-file timings and, with `coverage`, per-file line
 * coverage, including what the servers and other processes the tests start ran. A failing run
 * still yields a report; `exitCode` carries the suite's result.
 */
export async function runReport(
  root: string,
  options: { readonly coverage: boolean; readonly vitestArgs: readonly string[] },
): Promise<{ report: TestReport; exitCode: number }> {
  const out = mkdtempSync(join(tmpdir(), "ws-test-report-"));
  try {
    const jsonPath = join(out, "results.json");
    const coverageDir = join(out, "coverage");
    const childDir = join(out, "child-coverage");
    mkdirSync(childDir);
    const child = new ChildCoverage(root);
    const args = [
      "--reporter=dot",
      "--reporter=json",
      `--outputFile.json=${jsonPath}`,
      ...(options.coverage
        ? [
            "--coverage.enabled",
            "--coverage.provider=v8",
            "--coverage.reporter=json",
            "--coverage.reportOnFailure",
            `--coverage.reportsDirectory=${coverageDir}`,
            ...coverageInclude.map((glob) => `--coverage.include=${glob}`),
            ...coverageExclude.map((glob) => `--coverage.exclude=${glob}`),
          ]
        : []),
      ...options.vitestArgs,
    ];
    const fold = setInterval(() => foldChildCoverage(childDir, child, false), 2000);
    const started = performance.now();
    const exitCode = await withCompileCache((cacheDir) =>
      runVitest(args, {
        WHALESHARK_COMPILE_CACHE: cacheDir,
        ...(options.coverage ? { WHALESHARK_CHILD_COVERAGE: childDir } : {}),
      }),
    );
    const wallSeconds = (performance.now() - started) / 1000;
    clearInterval(fold);
    const files = parseJsonReporter(readFileSync(jsonPath, "utf8"), root, (path) =>
      countLines(root, path),
    );
    const finalPath = join(coverageDir, "coverage-final.json");
    if (!options.coverage || !existsSync(finalPath))
      return { report: { wallSeconds, files }, exitCode };
    foldChildCoverage(childDir, child, true);
    const istanbul = Object.values(
      JSON.parse(readFileSync(finalPath, "utf8")) as Record<string, IstanbulFile>,
    );
    const coverage = Object.fromEntries(
      [...lineCoverage(istanbul, child)].map(([path, pct]) => [relative(root, path), pct]),
    );
    return { report: { wallSeconds, files, coverage }, exitCode };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
