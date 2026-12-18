import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { readBounded } from "./bounded-file.ts";

export const desktopTimeoutMs = 240_000;

const stepsFile = "smoke-steps";

export function smokeSteps(profile: string, fail: (reason: string) => void) {
  let timer: NodeJS.Timeout | undefined;
  return (name: string, limitMs = 60_000) => {
    clearTimeout(timer);
    appendFileSync(join(profile, stepsFile), `${Date.now()} ${name}\n`);
    timer = setTimeout(() => fail(`Desktop smoke step timed out: ${name}`), limitMs);
    timer.unref();
  };
}

export function smokeReport(profile: string, started: number, passed: boolean) {
  const end = Date.now();
  const path = join(profile, stepsFile);
  const steps = existsSync(path) ? readBounded(path, 64 * 1024) : "";
  let name = "Launch";
  let report = "";
  for (const match of steps.matchAll(/^(\d+) (.+)\n/gm)) {
    const next = Number(match[1]);
    report += `${name} ${next - started} ms\n`;
    started = next;
    name = match[2]!;
  }
  return report + `${passed ? "" : "Failed during "}${name} ${end - started} ms\n`;
}
