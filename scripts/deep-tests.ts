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

export function summaryOf(failures: readonly string[], exitCode: number): string {
  if (failures.length > 0)
    return [`Failed: ${failures.length}`, ...failures.map((failure) => `- ${failure}`)].join("\n");
  return exitCode === 0
    ? "Every test of the second group passed."
    : `The second group stopped with code ${exitCode}, and no test is known to have failed.`;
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
    const failures = existsSync(output)
      ? failuresOf(JSON.parse(readFileSync(output, "utf8")) as Results, process.cwd())
      : [];
    print(`\n${summaryOf(failures, exitCode)}`);
    return exitCode;
  } finally {
    removeTree(folder);
  }
}
