import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { removeTree, runTests } from "./test-runner.ts";
import { deepGroup, testGroupVariable } from "./test-shards.ts";

/** These tests start many programs and measure time, so few of them may run at once. */
const deepWorkers = "2";

interface Results {
  readonly testResults: readonly {
    readonly name: string;
    readonly status: string;
    readonly assertionResults: readonly { readonly fullName: string; readonly status: string }[];
  }[];
}

/** One line for each failed test, and one for each file that failed outside its tests. */
export function failuresOf(results: Results, root: string): string[] {
  return results.testResults.flatMap(({ name, status, assertionResults }) => {
    const file = relative(root, name);
    const failed = assertionResults.filter((test) => test.status === "failed");
    if (failed.length > 0) return failed.map((test) => `${file}: ${test.fullName}`);
    return status === "failed" ? [`${file}: failed outside its tests`] : [];
  });
}

/** How many tests did not run, such as those that need a program that this computer lacks. */
export function skippedIn(results: Results): number {
  return results.testResults
    .flatMap(({ assertionResults }) => assertionResults)
    .filter(({ status }) => status !== "passed" && status !== "failed").length;
}

export function summaryOf(failures: readonly string[], exitCode: number, skipped = 0): string {
  const left = skipped > 0 ? [`Skipped on this computer: ${skipped}`] : [];
  if (failures.length > 0)
    return [
      ...left,
      `Failed: ${failures.length}`,
      ...failures.map((failure) => `- ${failure}`),
    ].join("\n");
  if (exitCode !== 0)
    return `The second group stopped with code ${exitCode}, and no test is known to have failed.`;
  return [
    ...left,
    skipped > 0
      ? "Every other test of the second group passed."
      : "Every test of the second group passed.",
  ].join("\n");
}

/**
 * Runs the second group of tests. Everything that they write to the temporary folder is in one
 * folder, which is gone when this returns.
 */
export async function runDeepTests(
  args: readonly string[],
  run = runTests,
  print: (text: string) => void = console.log,
): Promise<number> {
  const folder = mkdtempSync(join(tmpdir(), "wsd-"));
  try {
    const output = join(folder, "results.json");
    const exitCode = await run(
      ["--reporter=default", "--reporter=json", `--outputFile.json=${output}`, ...args],
      {
        [testGroupVariable]: deepGroup,
        TMPDIR: folder,
        VITEST_MAX_WORKERS: process.env.VITEST_MAX_WORKERS ?? deepWorkers,
        WHALESHARK_COMPILE_CACHE: join(folder, "compiled"),
      },
    );
    const results: Results = existsSync(output)
      ? (JSON.parse(readFileSync(output, "utf8")) as Results)
      : { testResults: [] };
    const failures = failuresOf(results, process.cwd());
    print(`\n${summaryOf(failures, exitCode, skippedIn(results))}`);
    return exitCode;
  } finally {
    removeTree(folder);
  }
}
