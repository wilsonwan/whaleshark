export interface FileTiming {
  readonly path: string;
  readonly seconds: number;
  readonly tests: number;
  readonly lines: number;
}

export interface TestReport {
  readonly wallSeconds: number;
  readonly files: readonly FileTiming[];
  /** Line coverage per source file, in percent, keyed by repository-relative path. */
  readonly coverage?: Readonly<Record<string, number>>;
}

export interface AreaTotal {
  readonly area: string;
  readonly files: number;
  readonly tests: number;
  readonly seconds: number;
  readonly lines: number;
}

export interface CoverageDrop {
  readonly path: string;
  readonly before: number;
  /** Undefined when the file no longer appears in the coverage report. */
  readonly after: number | undefined;
}

interface JsonReporterFile {
  readonly name: string;
  readonly startTime: number;
  readonly endTime: number;
  readonly assertionResults: readonly unknown[];
}

interface JsonReporterOutput {
  readonly testResults: readonly JsonReporterFile[];
}

function relativeTo(root: string, path: string): string {
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/**
 * Reads Vitest's JSON reporter output. A file's duration is its end time minus its start time,
 * which includes collection and setup, not only the test bodies.
 */
export function parseJsonReporter(
  text: string,
  root: string,
  countLines: (path: string) => number,
): FileTiming[] {
  const parsed = JSON.parse(text) as JsonReporterOutput;
  return parsed.testResults.map((file) => {
    const path = relativeTo(root, file.name);
    return {
      path,
      seconds: Math.max(0, file.endTime - file.startTime) / 1000,
      tests: file.assertionResults.length,
      lines: countLines(path),
    };
  });
}

/** The two leading path segments, such as `apps/server` or `packages/protocol`; one for `scripts`. */
export function areaOf(path: string): string {
  const parts = path.split("/");
  if (parts[0] === "apps" || parts[0] === "packages") return parts.slice(0, 2).join("/");
  return parts[0] ?? path;
}

export function areaTotals(files: readonly FileTiming[]): AreaTotal[] {
  const byArea = new Map<string, AreaTotal>();
  for (const file of files) {
    const area = areaOf(file.path);
    const total = byArea.get(area) ?? { area, files: 0, tests: 0, seconds: 0, lines: 0 };
    byArea.set(area, {
      area,
      files: total.files + 1,
      tests: total.tests + file.tests,
      seconds: total.seconds + file.seconds,
      lines: total.lines + file.lines,
    });
  }
  return [...byArea.values()].sort((a, b) => b.seconds - a.seconds);
}

/** Source files whose line coverage fell by more than `threshold` percentage points, worst first. */
export function coverageDrops(
  before: Readonly<Record<string, number>>,
  after: Readonly<Record<string, number>>,
  threshold = 10,
): CoverageDrop[] {
  const drops: CoverageDrop[] = [];
  for (const [path, was] of Object.entries(before)) {
    const now = after[path];
    if (now === undefined || was - now > threshold) drops.push({ path, before: was, after: now });
  }
  return drops.sort((a, b) => b.before - (b.after ?? 0) - (a.before - (a.after ?? 0)));
}

function seconds(value: number): string {
  return `${value.toFixed(1)}s`;
}

function sum(files: readonly FileTiming[], key: "seconds" | "tests" | "lines"): number {
  return files.reduce((total, file) => total + file[key], 0);
}

export function formatReport(
  report: TestReport,
  options: { readonly top: number; readonly baseline?: TestReport },
): string {
  const lines: string[] = [];
  const files = [...report.files].sort((a, b) => b.seconds - a.seconds);
  const totals = (r: TestReport) =>
    `wall ${seconds(r.wallSeconds)}, ${r.files.length} files, ${sum(r.files, "tests")} tests, ` +
    `${seconds(sum(r.files, "seconds"))} summed, ${sum(r.files, "lines")} test lines`;
  lines.push(`Now:      ${totals(report)}`);
  if (options.baseline) lines.push(`Baseline: ${totals(options.baseline)}`);
  lines.push("", `Slowest ${Math.min(options.top, files.length)} files:`);
  for (const file of files.slice(0, options.top)) {
    lines.push(
      `${seconds(file.seconds).padStart(8)} ${String(file.tests).padStart(5)} tests ` +
        `${String(file.lines).padStart(6)} lines  ${file.path}`,
    );
  }
  lines.push("", "Per area:");
  for (const area of areaTotals(files)) {
    lines.push(
      `${seconds(area.seconds).padStart(8)} ${String(area.files).padStart(4)} files ` +
        `${String(area.tests).padStart(6)} tests ${String(area.lines).padStart(7)} lines  ${area.area}`,
    );
  }
  if (report.coverage) {
    const entries = Object.entries(report.coverage).sort(([a], [b]) => a.localeCompare(b));
    lines.push("", `Line coverage (${entries.length} source files):`);
    for (const [path, pct] of entries) lines.push(`${pct.toFixed(1).padStart(6)}%  ${path}`);
  }
  if (report.coverage && options.baseline?.coverage) {
    const drops = coverageDrops(options.baseline.coverage, report.coverage);
    lines.push("", `Coverage drops over 10 points: ${drops.length}`);
    for (const drop of drops) {
      const after = drop.after === undefined ? "gone" : `${drop.after.toFixed(1)}%`;
      lines.push(`${drop.before.toFixed(1).padStart(6)}% -> ${after.padStart(6)}  ${drop.path}`);
    }
  }
  return lines.join("\n");
}

export interface ReportArgs {
  readonly coverage: boolean;
  readonly top: number;
  readonly save?: string;
  readonly baseline?: string;
  readonly from?: string;
  readonly vitestArgs: readonly string[];
}

/**
 * Parses `[--coverage] [--top N] [--save FILE] [--baseline FILE] [--from FILE] [-- vitest args]`.
 * `--from` reprints a saved report without running the suite.
 */
export function parseReportArgs(args: readonly string[]): ReportArgs {
  let coverage = false;
  let top = 40;
  let save: string | undefined;
  let baseline: string | undefined;
  let from: string | undefined;
  const vitestArgs: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    const value = () => {
      const next = args[++index];
      if (next === undefined) throw new Error(`${arg} needs a value.`);
      return next;
    };
    if (arg === "--") {
      vitestArgs.push(...args.slice(index + 1));
      break;
    }
    if (arg === "--coverage") coverage = true;
    else if (arg === "--top") top = Number(value());
    else if (arg === "--save") save = value();
    else if (arg === "--baseline") baseline = value();
    else if (arg === "--from") from = value();
    else vitestArgs.push(arg);
  }
  if (!Number.isSafeInteger(top) || top < 0) throw new Error("--top needs a whole number.");
  return {
    coverage,
    top,
    vitestArgs,
    ...(save ? { save } : {}),
    ...(baseline ? { baseline } : {}),
    ...(from ? { from } : {}),
  };
}
