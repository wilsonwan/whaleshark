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

/**
 * Programs with one of these inherited marks, excluding this server. With a previous tree,
 * also follow its surviving processes and descendants, even if they cleared their environment.
 */
export function programsOf(
  marks: ReadonlySet<string>,
  variable = agentVariable,
  previous?: readonly Program[],
): Program[] {
  if (marks.size === 0) return [];
  const known = previous && new Map(previous.map(({ pid, start }) => [pid, start]));
  const children = new Map<number, Program[]>();
  const programs: Program[] = [];
  for (const name of readdirSync("/proc")) {
    const pid = Number(name);
    if (!Number.isSafeInteger(pid) || pid === process.pid) continue;
    try {
      const found = readProcess(pid);
      if (!found || found.state === "Z") continue;
      const { group, start, parent } = found;
      const program = { pid, group, start };
      if (known?.get(pid) === start || marked(pid, variable, marks)) programs.push(program);
      else if (known) {
        const siblings = children.get(parent) ?? [];
        siblings.push(program);
        children.set(parent, siblings);
      }
    } catch {
      continue;
    }
  }
  for (const { pid, start } of programs) {
    for (const child of children.get(pid) ?? []) {
      if (Number(child.start) >= Number(start)) programs.push(child);
    }
  }
  return programs;
}

function marked(pid: number, variable: string, marks: ReadonlySet<string>) {
  try {
    const mark = markIn(readFileSync(`/proc/${pid}/environ`, "latin1"), variable);
    return mark !== undefined && marks.has(mark);
  } catch {
    return false;
  }
}

function markIn(environment: string, variable: string): string | undefined {
  const opening = `${variable}=`;
  return environment
    .split("\0")
    .find((entry) => entry.startsWith(opening))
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
