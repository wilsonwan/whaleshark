import {
  permissionModes,
  type Answer,
  type OfferedMode,
  type PermissionMode,
} from "@whaleshark/protocol";
import type { AdapterEvent, AdapterOpenOptions, AgentAdapter, ModeSwitch } from "./adapter.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";
import type { SessionClock } from "./timeline.ts";

export class MemoryProcesses implements AgentProcessRecorder {
  readonly pids = new Set<number>();

  add(pid: number): void {
    this.pids.add(pid);
  }

  remove(pid: number): void {
    this.pids.delete(pid);
  }
}

/** A clock whose time moves only when a test moves it, and that runs timers in time order. */
export class TestClock implements SessionClock {
  time = 1_765_450_800_000;
  #timers = new Map<number, { at: number; callback: () => void }>();
  #next = 1;

  now(): number {
    return this.time;
  }

  setTimeout(callback: () => void, ms: number): unknown {
    const id = this.#next++;
    this.#timers.set(id, { at: this.time + ms, callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.#timers.delete(handle as number);
  }

  /** Moves time on, running each timer that falls due, in the order they fall due. */
  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      let due: [number, { at: number; callback: () => void }] | undefined;
      for (const entry of this.#timers) {
        if (entry[1].at <= end && (due === undefined || entry[1].at < due[1].at)) due = entry;
      }
      if (due === undefined) break;
      this.#timers.delete(due[0]);
      this.time = Math.max(this.time, due[1].at);
      due[1].callback();
    }
    this.time = end;
  }
}

export const everyMode: readonly OfferedMode[] = permissionModes.map((mode) => ({
  mode,
  enforcedBy: "agent",
}));

export const fullAccessOnly: readonly OfferedMode[] = [
  { mode: "full-access", enforcedBy: "agent" },
];

/** One adapter session a test adapter opened, as the test sees it. */
export interface Opened {
  options: AdapterOpenOptions;
  turns: string[];
  interrupts: number;
  answers: { key: string; answer: Answer }[];
  closes: number;
  switches: PermissionMode[];
}

export interface PendingSwitch {
  mode: PermissionMode;
  settle: (result: ModeSwitch) => void;
}

/**
 * An adapter whose events the test reports by hand. It offers the modes it is given. A switch of
 * mode succeeds at once, unless the test sets `manual.switches`, and then each stays in `pending`
 * until the test settles it.
 */
export function testAdapter(id = "test", offered: readonly OfferedMode[] = everyMode) {
  const opened: Opened[] = [];
  const pending: PendingSwitch[] = [];
  const manual = { switches: false };
  const failures: { open?: Error; turn?: Error; hold?: Promise<void>; switch?: Error } = {};
  const adapter: AgentAdapter = {
    id,
    name: "Test agent",
    permissionModes: offered,
    check: async () => ({ state: "ready", version: null }),
    async open(options) {
      if (failures.hold) await failures.hold;
      if (failures.open) throw failures.open;
      const record: Opened = {
        options,
        turns: [],
        interrupts: 0,
        answers: [],
        closes: 0,
        switches: [],
      };
      opened.push(record);
      return {
        startTurn(text) {
          if (failures.turn) throw failures.turn;
          record.turns.push(text);
        },
        interrupt() {
          record.interrupts++;
        },
        answer(key, answer) {
          record.answers.push({ key, answer });
        },
        setMode(mode) {
          record.switches.push(mode);
          if (failures.switch) return Promise.reject(failures.switch);
          if (!manual.switches) return Promise.resolve({ outcome: "switched" });
          return new Promise((settle) => pending.push({ mode, settle }));
        },
        async close() {
          record.closes++;
        },
      };
    },
  };
  const last = () => {
    const record = opened.at(-1);
    if (!record) throw new Error("No adapter session is open");
    return record;
  };
  return {
    adapter,
    opened,
    failures,
    pending,
    manual,
    last,
    report: (event: AdapterEvent) => last().options.report(event),
  };
}
