import { folderMode, fileMode, tightenFolder } from "./private-files.ts";
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { killGraceMs, type ProgramTree } from "./program-tree.ts";
import { programs as defaultSystem, type Programs } from "./program.ts";
import { programsOf, signalPrograms } from "./agent-programs.ts";
import { isSystemError, osReason, unusable } from "./exit.ts";
import { readProcess, type ProcessReader } from "./process-stat.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

export const agentRecordsFolder = "agents";

const maxRecordBytes = 4096;

export interface AgentProcessRecorder {
  /** Request the tree on Unix too, for listings that need to stop it on server exit. */
  readonly needsTree?: boolean;
  /** Throws, with a message for people, when it cannot record. */
  add(pid: number, mark?: string, tree?: ProgramTree): void;
  /** The agent's own interface, which may listen in a child of the recorded process. */
  controlPort?(pid: number, port: number): void;
  /** Never throws: logs what it cannot do. */
  remove(pid: number, tree?: ProgramTree): void;
}

/** Sends a signal to a process or, with a negative id, to a group. Signal 0 only checks. It throws when it cannot. */
export type KillFunction = (pid: number, signal: NodeJS.Signals | 0) => void;

export function prepareRecordsFolder(dataDir: string, system = defaultSystem): string {
  const folder = join(dataDir, agentRecordsFolder);
  if (system.windows) return folder;
  try {
    mkdirSync(folder, { recursive: true, mode: folderMode(folder) });
    tightenFolder(folder);
  } catch (error) {
    throw unusable(`Cannot use the folder ${folder} for the records of agent processes`, error);
  }
  return folder;
}

interface AgentRecord {
  pid: number;
  group: number;
  start: string;
  /** What its programs carry in `agentVariable`. Absent in the record of an older server. */
  mark?: string;
}

export interface AgentRecordsOptions {
  folder: string;
  log: (line: string) => void;
  system?: Programs;
  readProcess?: ProcessReader;
}

export class AgentRecords implements AgentProcessRecorder {
  #options: AgentRecordsOptions;
  #live = new Set<ProgramTree>();

  constructor(options: AgentRecordsOptions) {
    this.#options = options;
  }

  add(pid: number, mark?: string, tree?: ProgramTree): void {
    if ((this.#options.system ?? defaultSystem).windows) {
      if (!tree?.windows || tree.child.pid !== pid)
        throw new Error("Missing Windows job for the program.");
      this.#live.add(tree);
      return;
    }
    const found = (this.#options.readProcess ?? readProcess)(pid);
    if (found === undefined) throw new Error(`the process ${pid} has no start time`);
    const record: AgentRecord = { pid, group: pid, start: found.start, mark };
    writeFileSync(join(this.#options.folder, String(pid)), JSON.stringify(record), {
      mode: fileMode(join(this.#options.folder, String(pid))),
    });
  }

  members() {
    return [...this.#live].flatMap((tree) => tree.members());
  }

  remove(pid: number, tree?: ProgramTree): void {
    if ((this.#options.system ?? defaultSystem).windows) {
      if (tree) this.#live.delete(tree);
      return;
    }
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
  system?: Programs;
  readProcess?: ProcessReader;
  kill?: KillFunction;
  clock?: SessionClock;
}

/**
 * Ends the agent processes an earlier server left behind when it was killed without running its
 * stop code. For each record whose process still exists with the same start time and process
 * group, the group gets `SIGTERM`, and what is left of it after 2 seconds gets `SIGKILL`. So does
 * each program that carries the mark of a record, also when the agent itself has ended.
 * Records whose process is gone, or whose process id now belongs to another process, signal
 * nothing. Every record that is not a folder is removed. It resolves once the groups ended.
 */
export async function endLeftoverAgents(options: EndLeftoverOptions): Promise<void> {
  if ((options.system ?? defaultSystem).windows) return;
  const { folder, log } = options;
  const readOne = options.readProcess ?? readProcess;
  const kill = options.kill ?? ((pid, signal) => void process.kill(pid, signal));
  const clock = options.clock ?? systemSessionClock;
  const groups = new Set<number>();
  const marks = new Set<string>();
  for (const name of recordNames(folder, log)) {
    const record = readRecord(folder, name, log);
    if (record === undefined) continue;
    if (record.mark !== undefined) marks.add(record.mark);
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
  const programs = programsOf(marks).filter(({ group }) => !groups.has(group));
  signalPrograms(programs, "SIGTERM");
  if (groups.size > 0 || programs.length > 0) {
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
    signalPrograms(programsOf(marks), "SIGKILL");
    if (programs.length > 0)
      log(`Ended the programs of agents that an earlier server left running (${programs.length})`);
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
    const { pid, group, start, mark } = value as Record<string, unknown>;
    if (
      typeof pid === "number" &&
      Number.isSafeInteger(pid) &&
      pid > 1 &&
      name === String(pid) &&
      group === pid &&
      typeof start === "string"
    ) {
      return { pid, group, start, ...(typeof mark === "string" && { mark }) };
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
