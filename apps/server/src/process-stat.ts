import { readFileSync } from "node:fs";
import { isSystemError } from "./exit.ts";

/** The start time and process group of a process as `/proc/<pid>/stat` gives them, or undefined when there is none. */
export type ProcessReader = (pid: number) => { start: string; group: number } | undefined;

/**
 * Fields 3–5 and 22 of a `/proc/<pid>/stat` text. The command name, field 2, may hold spaces and
 * parentheses, so the fields are counted from after the last closing parenthesis.
 */
export function parseProcessStat(stat: string) {
  const end = stat.lastIndexOf(")");
  if (end === -1) return undefined;
  const fields = stat
    .slice(end + 1)
    .trim()
    .split(/\s+/);
  const [state, parent, group] = fields;
  const start = fields[19];
  if (!state || parent === undefined || !/^\d+$/.test(parent)) return undefined;
  if (group === undefined || !/^-?\d+$/.test(group)) return undefined;
  if (start === undefined || !/^\d+$/.test(start)) return undefined;
  return { start, group: Number(group), parent: Number(parent), state };
}

export function readProcess(pid: number) {
  try {
    return parseProcessStat(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch (error) {
    if (isSystemError(error) && (error.code === "ENOENT" || error.code === "ESRCH")) {
      return undefined;
    }
    throw error;
  }
}
