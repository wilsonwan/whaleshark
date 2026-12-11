import {
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { killGraceMs } from "./agent-process.ts";
import { isSystemError, osReason, unusable } from "./exit.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

export const agentRecordsFolder = "agents";

const maxRecordBytes = 4096;

export interface AgentProcessRecorder {
  /** Throws, with a message for people, when it cannot record. */
  add(pid: number): void;
  /** Never throws: logs what it cannot do. */
  remove(pid: number): void;
}

/** The start time and process group of a process as `/proc/<pid>/stat` gives them, or undefined when there is none. */
export type ProcessReader = (pid: number) => { start: string; group: number } | undefined;

/** Sends a signal to a process or, with a negative id, to a group. Signal 0 only checks. It throws when it cannot. */
export type KillFunction = (pid: number, signal: NodeJS.Signals | 0) => void;

/**
 * Fields 5 and 22 of a `/proc/<pid>/stat` text. The command name, field 2, may hold spaces and
 * parentheses, so the fields are counted from after the last closing parenthesis.
 */
export function parseProcessStat(stat: string): { start: string; group: number } | undefined {
  const end = stat.lastIndexOf(")");
  if (end === -1) return undefined;
  const fields = stat
    .slice(end + 1)
    .trim()
    .split(/\s+/);
  const group = fields[2];
  const start = fields[19];
  if (group === undefined || !/^-?\d+$/.test(group)) return undefined;
  if (start === undefined || !/^\d+$/.test(start)) return undefined;
  return { start, group: Number(group) };
}

export const readProcess: ProcessReader = (pid) => {
  try {
    return parseProcessStat(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch (error) {
    if (isSystemError(error) && (error.code === "ENOENT" || error.code === "ESRCH")) {
      return undefined;
    }
    throw error;
  }
};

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
  readProcess?: ProcessReader;
}

export class AgentRecords implements AgentProcessRecorder {
  #options: AgentRecordsOptions;

  constructor(options: AgentRecordsOptions) {
    this.#options = options;
  }

  add(pid: number): void {
    const found = (this.#options.readProcess ?? readProcess)(pid);
    if (found === undefined) throw new Error(`the process ${pid} has no start time`);
    const record: AgentRecord = { pid, group: pid, start: found.start };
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
  readProcess?: ProcessReader;
  kill?: KillFunction;
  clock?: SessionClock;
}

/**
 * Ends the agent processes an earlier server left behind when it was killed without running its
 * stop code. For each record whose process still exists with the same start time and process
 * group, the group gets `SIGTERM`, and what is left of it after 2 seconds gets `SIGKILL`.
 * Records whose process is gone, or whose process id now belongs to another process, signal
 * nothing. Every record that is not a folder is removed. It resolves once the groups ended.
 */
export async function endLeftoverAgents(options: EndLeftoverOptions): Promise<void> {
  const { folder, log } = options;
  const readOne = options.readProcess ?? readProcess;
  const kill = options.kill ?? ((pid, signal) => void process.kill(pid, signal));
  const clock = options.clock ?? systemSessionClock;
  const groups = new Set<number>();
  for (const name of recordNames(folder, log)) {
    const record = readRecord(folder, name, log);
    if (record === undefined) continue;
    let current: ReturnType<ProcessReader>;
    try {
      current = readOne(record.pid);
    } catch (error) {
      log(`Cannot read the start time of the process ${record.pid}: ${osReason(error)}`);
    }
    if (current?.start !== record.start || current.group !== record.group) continue;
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
      if (lstatSync(join(folder, name)).isDirectory()) continue;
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

function readRecord(
  folder: string,
  name: string,
  log: (line: string) => void,
): AgentRecord | undefined {
  const file = join(folder, name);
  try {
    const status = lstatSync(file);
    if (status.isDirectory()) {
      log(`Leaving the folder ${file} in the records of agent processes alone`);
      return undefined;
    }
    if (!status.isFile()) return undefined;
    const text = readText(file);
    if (text === undefined) return undefined;
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) return undefined;
    const { pid, group, start } = value as Record<string, unknown>;
    if (
      typeof pid === "number" &&
      Number.isSafeInteger(pid) &&
      pid > 1 &&
      name === String(pid) &&
      group === pid &&
      typeof start === "string"
    ) {
      return { pid, group, start };
    }
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(isSystemError(error) && error.code === "ENOENT")) {
      log(`Cannot read the record ${file} of an agent process: ${osReason(error)}`);
    }
  }
  return undefined;
}

function readText(file: string): string | undefined {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const buffer = Buffer.alloc(maxRecordBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (read === 0) break;
      length += read;
    }
    return length > maxRecordBytes ? undefined : buffer.toString("utf8", 0, length);
  } finally {
    closeSync(fd);
  }
}
