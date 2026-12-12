import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { setTimeout } from "node:timers/promises";

type Run = (
  command: string,
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding,
) => { status: number | null; stderr: string; error?: Error };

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
  run: Run = spawnSync,
  pause: (ms: number) => Promise<void> = setTimeout,
  log: (message: string) => void = console.error,
) {
  for (let attempt = 1; ; attempt++) {
    log(`Gradle attempt ${attempt} of 3`);
    const result = run(
      "./gradlew",
      ["check", "assembleDebug", "assembleRelease", "--no-build-cache", "--info"],
      {
        cwd: "apps/android",
        encoding: "utf8",
        stdio: ["ignore", "inherit", "pipe"],
        maxBuffer: 1024 * 1024,
      },
    );
    if (result.stderr) log(result.stderr);
    if (result.error) throw result.error;
    if (result.status !== 1 || attempt === 3 || !failedDownload(result.stderr))
      return result.status ?? 1;
    await pause(attempt * 10_000);
  }
}

if (import.meta.main) process.exitCode = await runAndroidChecks();
