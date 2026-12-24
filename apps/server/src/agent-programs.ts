import { readdirSync, readFileSync } from "node:fs";
import { readProcess } from "./process-stat.ts";

/**
 * Holds a value of its own for each agent process. What the agent starts inherits it, also in a
 * session or a process group of its own.
 */
export const agentVariable = "WHALESHARK_AGENT";

export interface Program {
  pid: number;
  /** With the pid it names one process, as the system gives a pid again to another. */
  start: string;
  group: number;
}

/** The programs that came from the agent processes with these marks, and not this server itself. */
export function programsOf(marks: ReadonlySet<string>): Program[] {
  if (marks.size === 0) return [];
  return readdirSync("/proc").flatMap((name) => {
    const pid = Number(name);
    if (!Number.isSafeInteger(pid) || pid === process.pid) return [];
    try {
      const found = readProcess(pid);
      const mark = markIn(readFileSync(`/proc/${pid}/environ`, "latin1"));
      return found && mark !== undefined && marks.has(mark) ? [{ pid, ...found }] : [];
    } catch {
      return [];
    }
  });
}

function markIn(environment: string): string | undefined {
  const opening = `${agentVariable}=`;
  return environment
    .split("\0")
    .find((variable) => variable.startsWith(opening))
    ?.slice(opening.length);
}

/** Sends a signal to each program that still runs. */
export function signalPrograms(programs: readonly Program[], signal: NodeJS.Signals): void {
  for (const { pid, start } of programs) {
    try {
      if (readProcess(pid)?.start === start) process.kill(pid, signal);
    } catch {
      continue;
    }
  }
}
