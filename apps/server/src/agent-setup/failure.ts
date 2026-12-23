import { maxSetupReasonLength } from "@whaleshark/protocol";
import type { AgentCheck } from "../adapter.ts";
import { cutString } from "../item-size.ts";
import type { InstallOutcome } from "./install-process.ts";

export interface EndedInstall {
  name: string;
  update: boolean;
  outcome?: InstallOutcome;
  exitCode: number | null;
  log: string;
  check: AgentCheck;
}

/** Whether Whaleshark found the agent, read its version and can use that version. */
export function installed(check: AgentCheck) {
  return check.version !== null && check.state !== "missing" && check.state !== "outdated";
}

const causes: readonly [RegExp, (name: string) => string][] = [
  [
    /\bcurl: (?:command )?not found|\bcurl is (?:required|not installed)/i,
    () => "This computer has no curl. Install curl on it, then try again.",
  ],
  [
    /No space left on device|ENOSPC|disk quota exceeded/i,
    () => "The disk of this computer is full. Make some space, then try again.",
  ],
  [
    /^sudo: |\bsudo: .*(?:password|terminal|not found)|must be run as root|authentication is required/im,
    (name) =>
      `${name} needs administrator rights here, which Whaleshark does not have. Install it on this computer yourself, then check again.`,
  ],
  [
    /EACCES|Permission denied|not writable/i,
    (name) =>
      `Whaleshark may not write to the folder ${name} goes to. Open Details to see which one, then try again.`,
  ],
  [
    /\bCannot allocate memory|out of memory|\bKilled$/im,
    () => "This computer ran out of memory. Close something on it, then try again.",
  ],
  [
    /^curl: \((?:5|6|7|18|28|35|52|55|56|92)\)|Could not resolve host|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRE(?:SET|FUSED)|Network is unreachable/im,
    (name) =>
      `${name} could not be downloaded. Check the internet connection of this computer, then try again.`,
  ],
  [
    /^curl: \((?:22|60)\)/im,
    (name) => `The download of ${name} was refused. Try again in a few minutes.`,
  ],
];

/** One sentence or two for people: what went wrong, and what to do. */
export function installFailure(ended: EndedInstall): string {
  return cutString(sentence(ended), maxSetupReasonLength);
}

function sentence({ name, update, outcome, exitCode, log, check }: EndedInstall) {
  const step = update ? "update" : "installer";
  if (outcome === "stalled")
    return `The ${step} of ${name} did nothing for three minutes, so Whaleshark ended it. Try again.`;
  if (outcome === "timed-out")
    return `The ${step} of ${name} took longer than half an hour, so Whaleshark ended it. Try again.`;
  if (exitCode === 0) {
    if (check.state === "missing")
      return `The ${step} of ${name} finished, but Whaleshark cannot find ${name}. Open Details to see what it did.`;
    if (check.state === "outdated")
      return `The ${step} of ${name} finished, but this computer still uses version ${check.version}. Remove that one, then try again.`;
    return `The ${step} of ${name} finished, but ${name} does not run. Open Details to see what it did.`;
  }
  const cause = causes.find(([pattern]) => pattern.test(log));
  if (cause) return cause[1](name);
  if (exitCode === 137)
    return "The computer ended the installer, most likely because it ran out of memory. Try again.";
  return `The ${step} of ${name} failed. Open Details to see why, then try again.`;
}
