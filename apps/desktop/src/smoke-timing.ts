import { appendFileSync, existsSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { readBounded } from "./bounded-file.ts";

export const desktopTimeoutMs = 240_000;

const stepsFile = "smoke-steps";

export interface SmokeSteps {
  (name: string, limitMs?: number): void;
  /** Says what the step waits for from now on. A step that runs out of time prints it. */
  waitFor(what: string): void;
}

const shownWaits = 40;

export function smokeSteps(profile: string, fail: (reason: string) => void): SmokeSteps {
  let timer: NodeJS.Timeout | undefined;
  let waits: { what: string; since: number }[] = [];
  function timedOut(name: string) {
    const now = Date.now();
    const lines = waits.map(
      ({ what, since }, index) => `${what}, ${(waits[index + 1]?.since ?? now) - since} ms`,
    );
    const last = lines.pop();
    const shown = lines.slice(-shownWaits);
    const earlier = lines.length - shown.length;
    return [
      `Desktop smoke step timed out: ${name}`,
      last === undefined
        ? "It did not say what it waited for"
        : `The last thing it waited for: ${last}`,
      ...(lines.length ? ["Before that, in this step:"] : []),
      ...(earlier ? [`  ${earlier} earlier ones`] : []),
      ...shown.map((line) => `  ${line}`),
    ].join("\n");
  }
  const step = (name: string, limitMs = 60_000) => {
    clearTimeout(timer);
    waits = [];
    appendFileSync(join(profile, stepsFile), `${Date.now()} ${name}\n`);
    timer = setTimeout(() => fail(timedOut(name)), limitMs);
    timer.unref();
  };
  return Object.assign(step, {
    waitFor: (what: string) => void waits.push({ what, since: Date.now() }),
  });
}

function stepTimes(profile: string, started: number, passed: boolean) {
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

export interface ProcessEnd {
  code: number | null;
  signal?: NodeJS.Signals | null;
  /** Why the launcher itself stopped the process, if it did. */
  stopped?: string;
}

function howItEnded({ code, signal, stopped }: ProcessEnd) {
  const by = stopped === undefined ? "" : `, stopped by the launcher: ${stopped}`;
  if (signal) return `signal ${signal}${by}`;
  if (code === null) return `no exit code${by}`;
  const wrapped = Object.entries(constants.signals).find(([, number]) => number === code - 128);
  return `exit code ${code}${wrapped ? ` (signal ${wrapped[0]})` : ""}${by}`;
}

const endFile = "smoke-end";
const passedNote = "The check passed";
const shownNotes = 10;

/** Keeps the first two lines of a reason in the profile, for the launcher to read after the app has ended. */
export function noteEnd(profile: string, reason: string) {
  const line = reason.split("\n", 2).join(". ").slice(0, 500);
  appendFileSync(join(profile, endFile), `${new Date().toISOString()} ${line}\n`);
}

export function notePassed(profile: string) {
  noteEnd(profile, passedNote);
}

/** An exit code of 0 passes only if the app also said that its check passed. */
export function smokeResult(profile: string, started: number, end: ProcessEnd) {
  const path = join(profile, endFile);
  const notes = (existsSync(path) ? readBounded(path, 256 * 1024) : "").split("\n").filter(Boolean);
  const passed = end.code === 0 && notes.some((note) => note.endsWith(` ${passedNote}`));
  const times = stepTimes(profile, started, passed);
  if (passed) return { passed, report: times };
  const said = notes.length
    ? ["The app wrote down:", ...notes.slice(-shownNotes).map((note) => `  ${note}`)]
    : ["The app wrote down no reason"];
  return { passed, report: `${times}Ended with ${howItEnded(end)}\n${said.join("\n")}\n` };
}
