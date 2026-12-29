import {
  permissionModes,
  type AgentCapabilities,
  type Answer,
  type OfferedMode,
  type PermissionMode,
} from "@whaleshark/protocol";
import type {
  AdapterAttachment,
  AdapterEvent,
  AdapterOpenOptions,
  AgentAdapter,
  CheckOptions,
  ModelSwitch,
  ModeSwitch,
  SubagentStop,
  ReportedModel,
  RestartContext,
} from "./adapter.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";
import { Attachments, type AttachmentsOptions } from "./attachments/attachments.ts";
import type { SessionClock } from "./timeline.ts";
import type { DatabaseSync } from "node:sqlite";

export class MemoryProcesses implements AgentProcessRecorder {
  readonly pids = new Set<number>();

  add(pid: number): void {
    this.pids.add(pid);
  }

  remove(pid: number): void {
    this.pids.delete(pid);
  }
}

export const testPages = {
  dataDir: "/nonexistent/home/.whaleshark",
  uid: process.getuid?.() ?? 1000,
  readPage: () => Promise.reject(new Error("These tests read no page file")),
  readBuild: () => Promise.reject(new Error("These tests read no build")),
  readPicture: () => Promise.reject(new Error("These tests read no picture")),
};

export function testAttachments(
  db: DatabaseSync,
  clock: SessionClock,
  options: Partial<AttachmentsOptions> = {},
): Attachments {
  return new Attachments({
    db,
    dataDir: "/srv/whaleshark",
    uid: process.getuid?.() ?? 1000,
    log: () => {},
    clock,
    fail: (error) => {
      throw error;
    },
    ...options,
  });
}

/** A real-time clock scaled by `factor` so timeouts pass in order without waiting wall time. */
export function scaledClock(factor: number): SessionClock {
  if (!Number.isFinite(factor) || factor <= 0) {
    throw new RangeError(`Expected a positive clock scale, got ${factor}`);
  }
  let origin: number | undefined;
  return {
    now() {
      const real = Date.now();
      origin ??= real;
      return origin + Math.floor((real - origin) * factor);
    },
    setTimeout(callback, ms) {
      const scaled = ms <= 0 ? 0 : Math.max(1, Math.ceil(ms / factor));
      return setTimeout(callback, scaled);
    },
    clearTimeout(handle) {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
  };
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

  get pending(): number {
    return this.#timers.size;
  }

  /**
   * Moves the time on without running a timer; timers keep their distance ahead, as Node's do
   * after a machine sleeps.
   */
  jump(ms: number): void {
    this.time += ms;
    for (const timer of this.#timers.values()) timer.at += ms;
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

export interface Opened {
  options: AdapterOpenOptions;
  turns: string[];
  messageStarts: number[];
  restartContext?: RestartContext;
  turnAttachments: (readonly AdapterAttachment[])[];
  interrupts: number;
  answers: { key: string; answer: Answer }[];
  steers: { key: string; text: string }[];
  steerAttachments: Map<string, readonly AdapterAttachment[]>;
  closes: number;
  switches: PermissionMode[];
  modelSwitches: { model: string | null; thinkingLevel: string | null }[];
  compactions: number;
}

export interface PendingSwitch {
  mode: PermissionMode;
  settle: (result: ModeSwitch) => void;
  reject: (error: Error) => void;
}

export interface PendingModelSwitch {
  model: string | null;
  thinkingLevel: string | null;
  settle: (result: ModelSwitch) => void;
}

export const testModels: ReportedModel[] = [
  {
    id: "small",
    name: "Small",
    description: null,
    default: false,
    thinkingLevels: [],
    defaultThinkingLevel: null,
  },
  {
    id: "large",
    name: "Large",
    description: "The larger model",
    default: true,
    thinkingLevels: [
      { id: "low", name: "Low" },
      { id: "high", name: "High" },
    ],
    defaultThinkingLevel: "low",
  },
];

export function testAdapter(
  id = "test",
  offered: readonly OfferedMode[] = everyMode,
  capabilities: Partial<AgentCapabilities> = {},
) {
  const opened: Opened[] = [];
  const stops: { key: string; resolve: (result: SubagentStop) => void }[] = [];
  const pending: PendingSwitch[] = [];
  const pendingModels: PendingModelSwitch[] = [];
  const manual = {
    canResume: undefined as boolean | undefined,
    replaces: false,
    switches: false,
    modelSwitches: false,
  };
  const opens = { held: 0 };
  const listings: CheckOptions[] = [];
  const listing: {
    models: readonly ReportedModel[];
    hold?: Promise<void>;
    failure?: Error;
  } = { models: testModels };
  const failures: {
    open?: Error;
    turn?: Error;
    hold?: Promise<void>;
    holdTurn?: Promise<void>;
    holdClose?: Promise<void>;
    onClose?: () => void;
    reportOnClose?: readonly AdapterEvent[];
    switch?: Error;
  } = {};
  const adapter: AgentAdapter = {
    id,
    name: "Test agent",
    permissionModes: offered,
    capabilities: {
      steer: true,
      models: true,
      compact: true,
      contextUsage: true,
      limits: false,
      limitStop: false,
      spendReset: false,
      subagents: false,
      stopSubagent: false,
      relayedServers: false,
      images: true,
      files: true,
      audio: false,
      commands: false,
      ...capabilities,
    },
    check: async () => ({ state: "ready", version: null }),
    async listModels(options) {
      listings.push(options);
      if (listing.hold) await listing.hold;
      if (listing.failure) throw listing.failure;
      return listing.models;
    },
    async open(options) {
      if (failures.hold) {
        opens.held++;
        await failures.hold;
      }
      if (failures.open) throw failures.open;
      const record: Opened = {
        options,
        turns: [],
        messageStarts: [],
        turnAttachments: [],
        interrupts: 0,
        answers: [],
        steers: [],
        steerAttachments: new Map(),
        closes: 0,
        switches: [],
        modelSwitches: [],
        compactions: 0,
      };
      opened.push(record);
      return {
        canResume: manual.canResume,
        ...(manual.replaces && { replacesProcessOnModeChange: true as const }),
        startTurn(text, attachments, messageStart = 0, restartContext) {
          if (failures.turn) throw failures.turn;
          record.turns.push(text);
          record.messageStarts.push(messageStart);
          if (restartContext !== undefined) record.restartContext = restartContext;
          record.turnAttachments.push(attachments);
          return failures.holdTurn;
        },
        stopSubagent: (key) => new Promise((resolve) => stops.push({ key, resolve })),
        stopBackground: (key) => new Promise((resolve) => stops.push({ key, resolve })),
        interrupt() {
          record.interrupts++;
        },
        answer(key, answer) {
          record.answers.push({ key, answer });
        },
        steer(key, text, attachments) {
          record.steers.push({ key, text });
          record.steerAttachments.set(key, attachments);
        },
        setMode(mode) {
          record.switches.push(mode);
          if (failures.switch) return Promise.reject(failures.switch);
          if (!manual.switches) return Promise.resolve({ outcome: "switched" });
          return new Promise((settle, reject) => pending.push({ mode, settle, reject }));
        },
        setModel(model, thinkingLevel) {
          record.modelSwitches.push({ model, thinkingLevel });
          if (!manual.modelSwitches) return Promise.resolve({ outcome: "switched" });
          return new Promise((settle) => pendingModels.push({ model, thinkingLevel, settle }));
        },
        compact() {
          if (failures.turn) throw failures.turn;
          record.compactions++;
          return failures.holdTurn;
        },
        async close() {
          record.closes++;
          failures.onClose?.();
          for (const event of failures.reportOnClose ?? []) options.report(event);
          await failures.holdClose;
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
    opens,
    pending,
    pendingModels,
    stops,
    manual,
    listings,
    listing,
    last,
    report: (event: AdapterEvent) => last().options.report(event),
  };
}
