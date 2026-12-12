import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import type { Readable, Writable } from "node:stream";
import { setTimeout } from "node:timers/promises";

const diagnosticCharacters = 64 * 1024;

type Run = (
  command: string,
  args: string[],
  options: { cwd: string; stdio: ["ignore", "inherit", "pipe"] },
) => ChildProcess & { stderr: Readable };

function failedDownload(stderr: string) {
  if (
    /verification failed|verification of gradle distribution failed|compilation (?:error|failed)|lint found errors|there were failing tests/i.test(
      stderr,
    )
  )
    return false;
  if (/Plugin Repositories \(could not resolve plugin artifact/i.test(stderr)) return true;
  const download =
    /could not (?:GET|HEAD|download|get resource)|downloading from https?:|for URL: https?:/i;
  const transient =
    /(?:status code|HTTP response code:) (?:408|429|5\d\d)\b|connection (?:refused|reset)|timed? out|\btimeout\b|SocketTimeoutException/i;
  return download.test(stderr) && transient.test(stderr);
}

export async function runAndroidChecks(
  run: Run = spawn,
  pause: (ms: number) => Promise<void> = setTimeout,
  output: Writable = process.stderr,
) {
  for (let attempt = 1; ; attempt++) {
    output.write(`Gradle attempt ${attempt} of 3\n`);
    const child = run(
      "./gradlew",
      ["check", "assembleDebug", "assembleRelease", "--no-build-cache", "--info"],
      { cwd: "apps/android", stdio: ["ignore", "inherit", "pipe"] },
    );
    let tail = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      tail = (tail + chunk).slice(-diagnosticCharacters);
    });
    child.stderr.pipe(output, { end: false });
    await once(child, "close");
    if (child.exitCode !== 1 || attempt === 3 || !failedDownload(tail)) return child.exitCode ?? 1;
    await pause(attempt * 10_000);
  }
}

if (import.meta.main) process.exitCode = await runAndroidChecks();
