import { spawn } from "node:child_process";
import { once } from "node:events";
import { globSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { summaryOf } from "./deep-tests.ts";
import { removeTree } from "./test-runner.ts";

const project = "apps/android";

export function deepPhoneTests(root = process.cwd()): string[] {
  return globSync("*/src/test/**/*DeepTest.kt", { cwd: join(root, project) })
    .map((file) => file.replaceAll("\\", "/"))
    .sort();
}

/** Gradle has a test task of another name in the app than in its libraries. */
export function gradleArguments(files: readonly string[]): string[] {
  const modules = [...new Set(files.map((file) => file.slice(0, file.indexOf("/"))))];
  return [
    "-Pwhaleshark.testGroup=deep",
    "--continue",
    ...modules.flatMap((module) => [
      `:${module}:${module === "app" ? "testDebugUnitTest" : "test"}`,
      "--rerun",
    ]),
  ];
}

/** One line for each failed test in a report that Gradle wrote in the format of JUnit. */
export function failuresIn(report: string): string[] {
  return report
    .split("<testcase ")
    .slice(1)
    .filter((test) => /<(failure|error)\b/.test(test))
    .map((test) => {
      const [, name] = /\bname="([^"]*)"/.exec(test)!;
      const [, className] = /\bclassname="([^"]*)"/.exec(test)!;
      return `${className}: ${name}`;
    });
}

const skippedIn = (report: string) => report.split("<skipped").length - 1;

async function runGradle(args: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  const child = spawn("./gradlew", args, {
    cwd: project,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  const [code] = (await once(child, "close")) as [number | null];
  return code ?? 1;
}

/**
 * Runs the phone app's tests of the second group. What the programs that they start write to the
 * temporary folder is in one folder, which is gone when this returns.
 */
export async function runDeepPhoneTests(
  root = process.cwd(),
  run = runGradle,
  print: (text: string) => void = console.log,
): Promise<number> {
  const reports = () =>
    globSync("*/build/test-results/**/TEST-*DeepTest.xml", { cwd: join(root, project) }).map(
      (file) => join(root, project, file),
    );
  for (const report of reports()) rmSync(report);
  const folder = mkdtempSync(join(tmpdir(), "wsd-"));
  try {
    const exitCode = await run(gradleArguments(deepPhoneTests(root)), { TMPDIR: folder });
    const written = reports().map((report) => readFileSync(report, "utf8"));
    const skipped = written.reduce((sum, report) => sum + skippedIn(report), 0);
    print(`\n${summaryOf(written.flatMap(failuresIn), exitCode, skipped)}`);
    return exitCode;
  } finally {
    removeTree(folder);
  }
}
