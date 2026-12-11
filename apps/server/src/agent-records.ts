import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { killGraceMs } from "./agent-process.ts";
import { isSystemError, osReason, unusable } from "./exit.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

/** The folder in the data folder that holds one record for each running agent process. */
export const agentRecordsFolder = "agents";

/** The most a record file is read for. A longer file is not one of this server's. */
const maxRecordBytes = 4096;

/** What the code that runs agent processes tells about each one, so that a killed server's can be found. */
export interface AgentProcessRecorder {
  /** Records a running process. It throws, with a message for people, when it cannot. */
  add(pid: number): void;
  /** Removes the record of a process that ended. It never throws: it logs what it cannot do. */
  remove(pid: number): void;
}

/** The start time of a process as `/proc/<pid>/stat` gives it, or undefined when there is none. */
export type StartReader = (pid: number) => string | undefined;

/** Sends a signal to a process or, with a negative id, to a group. Signal 0 only checks. It throws when it cannot. */
export type KillFunction = (pid: number, signal: NodeJS.Signals | 0) => void;

/**
 * Field 22 of a `/proc/<pid>/stat` text. The command name, field 2, may hold spaces and
 * parentheses, so the fields are counted from after the last closing parenthesis.
 */
export function parseStartTime(stat: string): string | undefined {
  const end = stat.lastIndexOf(")");
  if (end === -1) return undefined;
  const fields = stat
    .slice(end + 1)
    .trim()
    .split(/\s+/);
  const start = fields[19];
  return start !== undefined && /^\d+$/.test(start) ? start : undefined;
}

export const readProcessStart: StartReader = (pid) => {
  try {
    return parseStartTime(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch (error) {
    if (isSystemError(error) && (error.code === "ENOENT" || error.code === "ESRCH")) {
      return undefined;
    }
    throw error;
  }
};

/** Makes the records folder in the data folder, with mode 0700, and returns its path. */
export function prepareRecordsFolder(dataDir: string): string {
  const folder = join(dataDir, agentRecordsFolder);
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
  } catch (error) {
    throw unusable(`Cannot use the folder ${folder} for the records of agent processes`, error);
  }
  return folder;
}

interface AgentRecord {
  pid: number;
  group: number;
  start: string;
}

export interface AgentRecordsOptions {
  folder: string;
  log: (line: string) => void;
  readStart?: StartReader;
}

/** Keeps one file in a folder for each running agent process. */
export class AgentRecords implements AgentProcessRecorder {
  #options: AgentRecordsOptions;

  constructor(options: AgentRecordsOptions) {
    this.#options = options;
  }

  add(pid: number): void {
    const start = (this.#options.readStart ?? readProcessStart)(pid);
    if (start === undefined) throw new Error(`the process ${pid} has no start time`);
    const record: AgentRecord = { pid, group: pid, start };
    writeFileSync(join(this.#options.folder, String(pid)), JSON.stringify(record), {
      mode: 0o600,
    });
  }

  remove(pid: number): void {
    const file = join(this.#options.folder, String(pid));
    try {
      unlinkSync(file);
    } catch (error) {
      if (isSystemError(error) && error.code === "ENOENT") return;
      this.#options.log(`Cannot remove the record ${file} of an agent process: ${osReason(error)}`);
    }
  }
}

export interface EndLeftoverOptions {
  folder: string;
  log: (line: string) => void;
  readStart?: StartReader;
  kill?: KillFunction;
  clock?: SessionClock;
}

/**
 * Ends the agent processes an earlier server left behind when it was killed without running its
 * stop code. For each record whose process still exists with the same start time, the process
 * group gets `SIGTERM`, and what is left of it after 2 seconds gets `SIGKILL`. Records whose
 * process is gone, or whose process id now belongs to another process, signal nothing. Every
 * record is removed. It resolves once the groups ended.
 */
export async function endLeftoverAgents(options: EndLeftoverOptions): Promise<void> {
  const { folder, log } = options;
  const readStart = options.readStart ?? readProcessStart;
  const kill = options.kill ?? ((pid, signal) => void process.kill(pid, signal));
  const clock = options.clock ?? systemSessionClock;
  const groups = new Set<number>();
  for (const name of recordNames(folder, log)) {
    const record = readRecord(join(folder, name), log);
    if (record === undefined) continue;
    let current: string | undefined;
    try {
      current = readStart(record.pid);
    } catch (error) {
      log(`Cannot read the start time of the process ${record.pid}: ${osReason(error)}`);
    }
    if (current !== record.start) continue;
    try {
      kill(-record.group, "SIGTERM");
      groups.add(record.group);
    } catch (error) {
      if (!(isSystemError(error) && error.code === "ESRCH")) {
        log(`Cannot end the agent process group ${record.group}: ${osReason(error)}`);
      }
    }
  }
  if (groups.size > 0) {
    await new Promise<void>((resolve) => clock.setTimeout(resolve, killGraceMs));
    for (const group of groups) {
      if (alive(kill, group)) {
        try {
          kill(-group, "SIGKILL");
        } catch (error) {
          if (!(isSystemError(error) && error.code === "ESRCH")) {
            log(`Cannot end the agent process group ${group}: ${osReason(error)}`);
          }
        }
      }
      log(`Ended the agent process group ${group} that an earlier server left running`);
    }
  }
  for (const name of recordNames(folder, log)) {
    try {
      unlinkSync(join(folder, name));
    } catch (error) {
      if (isSystemError(error) && error.code === "ENOENT") continue;
      log(`Cannot remove the record ${join(folder, name)}: ${osReason(error)}`);
    }
  }
}

function alive(kill: KillFunction, group: number): boolean {
  try {
    kill(-group, 0);
    return true;
  } catch (error) {
    return !(isSystemError(error) && error.code === "ESRCH");
  }
}

function recordNames(folder: string, log: (line: string) => void): string[] {
  try {
    return readdirSync(folder);
  } catch (error) {
    log(`Cannot read the records of agent processes in ${folder}: ${osReason(error)}`);
    return [];
  }
}

function readRecord(file: string, log: (line: string) => void): AgentRecord | undefined {
  try {
    const text = readFileSync(file, "utf8");
    if (text.length > maxRecordBytes) return undefined;
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) return undefined;
    const { pid, group, start } = value as Record<string, unknown>;
    if (
      typeof pid === "number" &&
      Number.isSafeInteger(pid) &&
      pid > 1 &&
      typeof group === "number" &&
      Number.isSafeInteger(group) &&
      group > 1 &&
      typeof start === "string"
    ) {
      return { pid, group, start };
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      log(`Cannot read the record ${file} of an agent process: ${osReason(error)}`);
    }
  }
  return undefined;
}
