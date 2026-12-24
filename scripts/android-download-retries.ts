import type { Writable } from "node:stream";
import { setTimeout } from "node:timers/promises";
import { failedDownload, type StepResult } from "./step-failure.ts";

const retrySeconds = [30, 60, 120, 240];

export interface RetryTools {
  pause?: (ms: number) => Promise<void>;
  output?: Pick<Writable, "write">;
  random?: () => number;
}

/** Runs Gradle again after a pause while a download fails, up to five times. Returns the last result. */
export async function repeatFailedDownloads(
  runGradle: () => StepResult | Promise<StepResult>,
  { pause = setTimeout, output = process.stderr, random = Math.random }: RetryTools = {},
): Promise<StepResult> {
  for (let attempt = 1; ; attempt++) {
    output.write(`Gradle attempt ${attempt} of ${retrySeconds.length + 1}\n`);
    const result = await runGradle();
    const delay = retrySeconds[attempt - 1];
    if (
      result.status !== 1 ||
      delay === undefined ||
      !failedDownload(result.stderr?.toString() ?? "")
    )
      return result;
    const seconds = Math.round(delay * (0.9 + random() * 0.2));
    output.write(`\nRetrying in ${seconds}s\n`);
    await pause(seconds * 1000);
  }
}
