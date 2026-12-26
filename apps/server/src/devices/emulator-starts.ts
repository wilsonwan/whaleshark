import {
  sameEmulatorSettings,
  type Device,
  type DeviceList,
  type EmulatorSettings,
} from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import type { DeviceNotes } from "./device-notes.ts";
import { DeviceRefused, type PlatformEmulators } from "./platform.ts";

const checkMs = 30_000;
const idleMs = 30 * 60_000;
/** What the rest of a Mac keeps, as it does not say how much memory it could free. */
const macKeeps = 4 * 1024 ** 3;

export interface ComputerMemory {
  total: number;
  /** What programs can still take. Undefined when the system does not say. */
  free: number | undefined;
}

export interface EmulatorStartsOptions {
  emulators: PlatformEmulators | undefined;
  clock: SessionClock;
  notes: DeviceNotes;
  memory: () => ComputerMemory;
  /** Follows the devices until `stop`, and tells each change. */
  follow: (changed: (list: DeviceList) => void) => {
    list: Promise<DeviceList>;
    stop: () => void;
  };
  /** Whether a person or an agent has it now. */
  isUsed(device: string): boolean;
  /** Whether a turn of the session runs. */
  isWorking(session: string): boolean;
  /** What `shown` gives may be different now. */
  changed(): void;
  log(line: string): void;
}

/** Somebody ended the wait for a start. */
export class StartCancelled extends DeviceRefused {
  constructor() {
    super("The start was cancelled.");
  }
}

interface Waiting {
  controller: AbortController;
  device: string;
  /** The session whose agent asked. Undefined for the person. */
  session: string | undefined;
  waitsFor?: string | undefined;
  /** Resolves with the id that it runs under. */
  started: Promise<string>;
  start(id: string): void;
  refuse(error: Error): void;
}

interface Started {
  memory: number;
  session: string | undefined;
  usedAt: number;
}

const runs = ({ kind, state, isStopping }: Device) =>
  kind === "emulator" && (state !== "off" || isStopping === true);
const inGigabytes = (bytes: number) => (bytes / 1024 ** 3).toFixed(bytes < 1024 ** 3 ? 1 : 0);

/**
 * Starts emulators when there is room for them, first come, first served. It stops by itself only
 * those that an agent started.
 */
export class EmulatorStarts {
  readonly #options: EmulatorStartsOptions;
  readonly #editing = new Set<string>();
  readonly #waiting: Waiting[] = [];
  readonly #started = new Map<string, Started>();
  #devices: readonly Device[] = [];
  #stopFollowing: (() => void) | undefined;
  #timer: unknown;
  #isStepping = false;
  #mustStepAgain = false;

  constructor(options: EmulatorStartsOptions) {
    this.#options = options;
  }

  shown(list: DeviceList): DeviceList {
    const { emulators, notes, memory } = this.#options;
    return {
      ...list,
      devices: list.devices.map((device) => {
        const waitsFor = this.#waiting.find((each) => each.device === device.id)?.waitsFor;
        return waitsFor ? { ...device, waitsFor } : device;
      }),
      ...(emulators &&
        list.emulators && {
          emulators: { ...list.emulators, atOnce: notes.values.atOnce, memory: memory().total },
        }),
    };
  }

  /**
   * Starts it, or lets it wait for room. Without a session, a person asked. Rejects when it cannot
   * start here at all. `started` resolves with its new id, and rejects when the wait is given up.
   */
  async start(
    device: string,
    session?: string,
  ): Promise<{ device: string; started: Promise<string> }> {
    const list = await this.#follow();
    try {
      const row = list.devices.find(({ id }) => id === device);
      if (!row) throw new DeviceRefused("This emulator is not there any more.");
      if (row.isStopping)
        throw new DeviceRefused(`${row.name} still stops. Try again in a moment.`);
      if (row.state !== "off") return { device, started: Promise.resolve(device) };
      if (!this.#options.emulators || !list.emulators || list.emulators.problem)
        throw new DeviceRefused("This computer cannot run emulators yet.");
      const waiting =
        this.#waiting.find((each) => each.device === device) ?? this.#wait(device, session);
      if (session === undefined) waiting.session = undefined;
      await this.#step();
      const isWaiting = this.#waiting.includes(waiting);
      return { device: isWaiting ? device : await waiting.started, started: waiting.started };
    } finally {
      this.#rest();
    }
  }

  /** What the start of a device waits for. */
  blocker(device: string): Device | undefined {
    const id = this.#waiting.find((each) => each.device === device)?.waitsFor;
    return this.#devices.find((each) => each.id === id);
  }

  /** Stops it or ends its wait. An agent stops only what an agent started. */
  async stop(device: string, session?: string): Promise<void> {
    if (this.#waiting.some((each) => each.device === device)) return this.giveUp(device, session);
    const { emulators } = this.#options;
    const { devices } = await this.#follow();
    try {
      const row = devices.find(({ id }) => id === device);
      if (!row || !runs(row)) return;
      if (session !== undefined && !this.isStartedByAgent(device))
        throw new DeviceRefused("No agent started this emulator, so only the person stops it.");
      if (!emulators || row.kind !== "emulator")
        throw new DeviceRefused("This device cannot be stopped from here.");
      await emulators.stop(device);
    } finally {
      this.#rest();
    }
  }

  async create(settings: EmulatorSettings): Promise<string> {
    const { emulators } = this.#options;
    const list = await this.#follow();
    try {
      if (!emulators || !list.emulators?.versions)
        throw new DeviceRefused("This computer cannot make emulators.");
      return await emulators.create(settings);
    } finally {
      this.#rest();
    }
  }

  /** Resolves with its id from now on. One that runs stops for it and starts again. */
  async change(
    device: string,
    settings: EmulatorSettings,
    expected?: EmulatorSettings,
  ): Promise<string> {
    return this.#whileOff(
      device,
      async (emulators, id, didRun) => {
        await emulators.change(id, settings);
        return didRun ? (await this.start(id)).device : id;
      },
      expected,
    );
  }

  async delete(device: string): Promise<void> {
    await this.#whileOff(device, async (emulators, id) => {
      this.giveUp(id);
      await emulators.delete(id);
    });
  }

  /** Stops an emulator that this server made, and gives the id that it has while it is off. */
  async #whileOff<T>(
    device: string,
    work: (emulators: PlatformEmulators, id: string, didRun: boolean) => Promise<T>,
    expected?: EmulatorSettings,
  ): Promise<T> {
    const { emulators } = this.#options;
    const { devices } = await this.#follow();
    try {
      const row = devices.find(({ id }) => id === device);
      if (!row || !emulators) throw new DeviceRefused("This emulator is not there any more.");
      if (!row.settings)
        throw new DeviceRefused("Whaleshark did not make this emulator, so it leaves it as it is.");
      const running = runs(row);
      const off = running ? emulators.offIdOf(device) : device;
      if (off === undefined) throw new DeviceRefused("Stop this emulator first.");
      if (this.#editing.has(off) || (expected && !sameEmulatorSettings(row.settings, expected)))
        throw new DeviceRefused("The settings changed. Open them again.");
      this.#editing.add(off);
      try {
        if (running) await emulators.stop(device);
        return await work(emulators, off, running);
      } finally {
        this.#editing.delete(off);
      }
    } finally {
      this.#rest();
    }
  }

  isStartedByAgent(device: string): boolean {
    return this.#started.get(device)?.session !== undefined;
  }

  /** Ends the wait of a device. A session ends only its own. */
  giveUp(device: string, session?: string): void {
    const waiting = this.#waiting.find((each) => each.device === device);
    if (!waiting || (session !== undefined && waiting.session !== session)) return;
    waiting.controller.abort();
    this.#remove(waiting);
    waiting.refuse(new StartCancelled());
    void this.#step();
  }

  setAtOnce(count: number): void {
    this.#options.notes.set({ atOnce: count });
    this.#options.changed();
    void this.#step();
  }

  /** Looks again whether there is room. */
  check(): void {
    if (this.#waiting.length) void this.#step();
  }

  async close(): Promise<void> {
    for (const waiting of this.#waiting.splice(0)) {
      waiting.controller.abort();
      waiting.refuse(new DeviceRefused("The server stops."));
    }
    this.#started.clear();
    this.#rest();
    await this.#options.emulators?.close();
  }

  #wait(device: string, session: string | undefined): Waiting {
    let settle: Pick<Waiting, "start" | "refuse"> = { start: () => {}, refuse: () => {} };
    const started = new Promise<string>((start, refuse) => (settle = { start, refuse }));
    started.catch(() => {});
    const waiting: Waiting = {
      controller: new AbortController(),
      device,
      session,
      started,
      ...settle,
    };
    this.#waiting.push(waiting);
    return waiting;
  }

  #remove(waiting: Waiting): void {
    const at = this.#waiting.indexOf(waiting);
    if (at >= 0) this.#waiting.splice(at, 1);
    this.#options.changed();
  }

  async #follow(): Promise<DeviceList> {
    const { follow } = this.#options;
    const { list, stop } = follow((next) => this.#take(next));
    const known = await list;
    if (this.#stopFollowing) stop();
    else {
      this.#stopFollowing = stop;
      this.#tick();
    }
    this.#devices = known.devices;
    return known;
  }

  /** Follows no longer than there is something to wait for or to stop. */
  #rest(): void {
    if (this.#waiting.length || this.#started.size) return;
    this.#stopFollowing?.();
    this.#stopFollowing = undefined;
    this.#options.clock.clearTimeout(this.#timer);
  }

  #take({ tools, devices }: DeviceList): void {
    if (tools !== "ready") return;
    this.#devices = devices;
    for (const id of this.#started.keys())
      if (!devices.some((device) => device.id === id && runs(device))) this.#started.delete(id);
    this.#markUsed();
    queueMicrotask(() => {
      if (this.#waiting.length) void this.#step();
      else this.#rest();
    });
  }

  #tick(): void {
    const { clock } = this.#options;
    this.#timer = clock.setTimeout(() => {
      this.#stopIdle();
      void this.#step();
      this.#tick();
    }, checkMs);
  }

  #stopIdle(): void {
    const now = this.#options.clock.now();
    this.#markUsed();
    for (const [device, { session, usedAt }] of this.#started)
      if (session !== undefined && now - usedAt >= idleMs) this.#end(device);
  }

  observed(device: string): void {
    const started = this.#started.get(device);
    if (started) started.usedAt = this.#options.clock.now();
  }

  #markUsed(): void {
    for (const [device, started] of this.#started)
      if (this.#options.isUsed(device)) started.usedAt = this.#options.clock.now();
  }

  #end(device: string): void {
    if (this.#devices.some(({ id, isStopping }) => id === device && isStopping)) return;
    this.#options.emulators
      ?.stop(device)
      .catch((error: unknown) =>
        this.#options.log(`Could not stop an emulator: ${(error as Error).message}`),
      );
  }

  /** One at a time, as a start takes a while to show in the list. */
  async #step(): Promise<void> {
    if (this.#isStepping) {
      this.#mustStepAgain = true;
      return;
    }
    this.#isStepping = true;
    try {
      do {
        this.#mustStepAgain = false;
        for (let next = this.#waiting[0]; next && (await this.#attempt(next));)
          next = this.#waiting[0];
      } while (this.#mustStepAgain);
      const [first, ...others] = this.#waiting;
      for (const other of others) this.#waitFor(other, first?.waitsFor);
    } finally {
      this.#isStepping = false;
    }
  }

  #waitFor(waiting: Waiting, device: string | undefined): void {
    if (waiting.waitsFor === device) return;
    waiting.waitsFor = device;
    this.#options.changed();
  }

  /** False when it goes on waiting. */
  async #attempt(waiting: Waiting): Promise<boolean> {
    const { emulators, clock } = this.#options;
    if (!emulators) return false;
    try {
      const memory = emulators.memoryFor(waiting.device);
      const blocker = this.#blockerOf(memory);
      if (blocker) {
        this.#waitFor(waiting, blocker.id);
        return false;
      }
      const { signal } = waiting.controller;
      const id = await emulators.start(waiting.device, signal);
      if (signal.aborted) {
        this.#end(id);
        return true;
      }
      this.#started.set(id, { memory, session: waiting.session, usedAt: clock.now() });
      waiting.start(id);
    } catch (error) {
      waiting.refuse(error as Error);
    }
    this.#remove(waiting);
    return true;
  }

  /** What has to stop first. It stops by itself when an agent started it and nobody has it. */
  #blockerOf(needs: number): Device | undefined {
    const running = this.#devices.filter(runs);
    const missing = this.#missingMemory(needs, running);
    if (running.length < this.#options.notes.values.atOnce && missing === undefined)
      return undefined;
    if (!running.length)
      throw new DeviceRefused(
        `This computer has too little free memory for an emulator. It needs about ${inGigabytes(needs)} GB, and ${inGigabytes(missing ?? 0)} GB is free.`,
      );
    const stopping = running.find(({ isStopping }) => isStopping);
    if (stopping) return stopping;
    const unused = running.find(({ id }) => this.#isLeft(id));
    if (unused) this.#end(unused.id);
    return unused ?? running[0];
  }

  #isLeft(device: string): boolean {
    const session = this.#started.get(device)?.session;
    if (session === undefined || this.#options.isUsed(device)) return false;
    return !this.#options.isWorking(session);
  }

  /** What is free when that is not enough. One that starts has yet to take its part. */
  #missingMemory(needs: number, running: readonly Device[]): number | undefined {
    const { total, free } = this.#options.memory();
    let left = free ?? total - macKeeps;
    for (const { id, offId, state } of running) {
      if (free !== undefined && state !== "starting") continue;
      left -=
        this.#started.get(id)?.memory ??
        (offId && this.#options.emulators ? this.#options.emulators.memoryFor(offId) : needs);
    }
    return left >= needs ? undefined : Math.max(0, left);
  }
}
