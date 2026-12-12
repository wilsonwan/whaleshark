import { readdirSync } from "node:fs";
import { readProcess, type ProcessReader } from "../agent-records.ts";
import { killProcessGroup } from "../agent-process.ts";

function read(pid: number) {
  try {
    return readProcess(pid);
  } catch {
    return undefined;
  }
}

export class SetupGroup {
  #pid: number;
  #read: ProcessReader;
  #start?: string;
  #members?: Map<number, string>;
  #entries: () => string[];

  constructor(pid: number, lookup: ProcessReader = read, entries = () => readdirSync("/proc")) {
    this.#pid = pid;
    this.#read = lookup;
    this.#entries = entries;
    this.#start = lookup(pid)?.start;
  }

  #remainingMembers() {
    const members = new Map<number, string>();
    try {
      process.kill(-this.#pid, 0);
      for (const name of this.#entries()) {
        if (!/^\d+$/.test(name)) continue;
        const pid = Number(name);
        const current = this.#read(pid);
        if (current?.group === this.#pid) members.set(pid, current.start);
      }
    } catch {
      return members;
    }
    return members;
  }

  afterExit() {
    this.#members ??= this.#remainingMembers();
    if (this.#read(this.#pid)) return false;
    for (const [pid, start] of this.#members) {
      const current = this.#read(pid);
      if (current?.start === start && current.group === this.#pid) return true;
    }
    return false;
  }

  #ownsGroup() {
    const leader = this.#read(this.#pid);
    if (!leader) return this.afterExit();
    return !this.#members && leader.start === this.#start && leader.group === this.#pid;
  }

  terminate() {
    if (!this.#ownsGroup()) return false;
    try {
      process.kill(-this.#pid, "SIGTERM");
      return true;
    } catch {
      return false;
    }
  }

  kill() {
    if (this.#ownsGroup()) killProcessGroup(this.#pid);
  }
}
