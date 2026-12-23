import { readdirSync, readFileSync } from "node:fs";
import { readProcess } from "../agent-records.ts";

export const setupVariable = "WHALESHARK_SETUP";

function read(path: string) {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

function start(pid: number) {
  try {
    return readProcess(pid);
  } catch {
    return undefined;
  }
}

/**
 * The processes a setup started, also those that moved to a session or a group of their own: each
 * inherits `setupVariable` with the setup's id.
 */
export class SetupTree {
  #marker: string;
  #leader: number;
  #leading = true;
  #known = new Map<number, string>();

  constructor(id: string, leader: number) {
    this.#marker = `${setupVariable}=${id}\0`;
    this.#leader = leader;
  }

  /** After this the group's number may be given to other processes. */
  leaderEnded() {
    this.pids();
    this.#leading = false;
  }

  pids(): number[] {
    const found = new Map<number, string>();
    for (const name of readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      const pid = Number(name);
      const marked = read(`/proc/${name}/environ`)?.includes(this.#marker);
      const process = start(pid);
      if (
        process &&
        (marked ||
          this.#known.get(pid) === process.start ||
          (this.#leading && process.group === this.#leader))
      )
        found.set(pid, process.start);
    }
    this.#known = found;
    return [...found.keys()].filter((pid) => this.#leading || pid !== this.#leader);
  }

  signal(signal: NodeJS.Signals) {
    for (const pid of this.pids()) {
      try {
        process.kill(pid, signal);
      } catch {
        continue;
      }
    }
  }

  /** How many bytes the processes that run now have written, to files and to pipes. */
  written(): number {
    let sum = 0;
    for (const pid of this.pids()) {
      const count = /^wchar: (\d+)$/m.exec(read(`/proc/${pid}/io`)?.toString("latin1") ?? "");
      sum += Number(count?.[1] ?? 0);
    }
    return sum;
  }
}
