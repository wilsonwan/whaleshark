import {
  maxDeviceCountdown,
  type Device,
  type DeviceAct,
  type DeviceUse as ShownUse,
} from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import { desktopId } from "./desktops.ts";
import { DeviceRefused } from "./platform.ts";

/** How long after the last touch of the person the agent goes on. */
const personMs = 30_000;
/** How long a call of an agent waits for its turn. */
const maxWaitMs = 60_000;
/** How long an agent keeps a device between two actions, while its turn goes on. */
const keepMs = 3 * 60_000;
/** How long an action is still shown after it ended, as many are too short to read. */
const showMs = 3_000;
const checkMs = 1_000;

/** The wait for a device ended, because the person or the agent of another session uses it. */
export class DeviceBusy extends Error {
  /** The other session. Undefined for the person. */
  readonly session: string | undefined;

  constructor(session?: string) {
    super("The device is in use");
    this.session = session;
  }
}

interface Use {
  connection?: symbol;
  session?: string;
  /** The calls of the session that wait or run. */
  calls: number;
  isActing: boolean;
  act?: DeviceAct;
  actedAt: number;
  touchedAt?: number;
  taken?: boolean;
  opening?: symbol;
  touches: number;
}

export interface DeviceUsesOptions {
  clock: SessionClock;
  /** Whether a turn of the session runs. */
  isWorking: (session: string) => boolean;
  /** Whether a person has a finger on the screen. */
  isHeld: (device: string) => boolean;
  /** What `of` gives may be different now. */
  changed: () => void;
}

/** Who may act on each device: one agent at a time, and the person before any agent. */
export class DeviceUses {
  readonly #options: DeviceUsesOptions;
  readonly #uses = new Map<string, Use>();
  readonly #waiting = new Set<() => void>();
  #timer: unknown;

  constructor(options: DeviceUsesOptions) {
    this.#options = options;
  }

  of(device: string): ShownUse | undefined {
    const use = this.#uses.get(device);
    if (!use?.session) return undefined;
    const left = this.#personLeft(device, use);
    const goesOnIn = Math.ceil(left / 1_000);
    return {
      session: use.session,
      ...(use.act && !left && { act: use.act }),
      ...(left && { person: goesOnIn <= maxDeviceCountdown ? { goesOnIn } : {} }),
    };
  }

  /** How often a person has touched the device. */
  touches(device: string): number {
    return this.#uses.get(device)?.touches ?? 0;
  }

  releasedInput(device: string): void {
    const use = this.#uses.get(device);
    if (use) use.touches++;
  }

  touched(device: string): void {
    const use = this.#use(device);
    const isKnown =
      use.touchedAt !== undefined && this.#personLeft(device, use) > maxDeviceCountdown * 1_000;
    use.touches++;
    use.touchedAt = this.#options.clock.now();
    if (!isKnown) this.#update();
  }

  holdForBuild(device: string): () => void {
    const use = this.#use(device);
    const opening = Symbol();
    use.opening = opening;
    use.touches++;
    this.#update();
    return () => {
      if (use.opening !== opening) return;
      use.opening = undefined;
      this.#update();
    };
  }

  take(device: string, session: string) {
    const use = this.#use(device);
    use.taken = true;
    use.session = session;
    use.touches++;
    this.#update();
  }

  giveBack(device: string): void {
    const use = this.#uses.get(device);
    if (!use) return;
    use.taken = false;
    use.touchedAt = undefined;
    this.#update();
  }

  guard(device: string, act?: DeviceAct): () => void {
    const use = this.#use(device);
    const connection = act === "start" ? undefined : (use.connection ??= Symbol());
    return () => {
      if (this.#uses.get(device) !== use || (connection && use.connection !== connection))
        throw new DeviceRefused("This device is not there any more.");
    };
  }

  /** Forgets the devices that are not there any more. */
  keep(devices: readonly Device[]): void {
    const states = new Map(devices.map(({ id, state }) => [id, state]));
    for (const [id, use] of this.#uses) {
      if (!states.has(id)) this.#uses.delete(id);
      else if (states.get(id) !== "ready") use.connection = undefined;
    }
    for (const go of this.#waiting) go();
  }

  stop(): void {
    this.#options.clock.clearTimeout(this.#timer);
    this.keep([]);
  }

  /** Shows what an agent looks at, when it is the one that uses the device. Never waits. */
  async look<T>(
    device: string,
    session: string,
    act: DeviceAct,
    work: () => Promise<T>,
  ): Promise<T> {
    const use = this.#uses.get(device);
    if (use?.session !== session || use.isActing) return work();
    this.#show(use, act);
    try {
      return await work();
    } finally {
      use.actedAt = this.#options.clock.now();
    }
  }

  /**
   * Does the work once no person and no other agent uses the device. Rejects with `DeviceBusy` after
   * a minute outside a takeover or build opening, unless a person holds a desktop. Cancellation always
   * ends the wait.
   */
  async run<T>(
    device: string,
    session: string,
    act: DeviceAct,
    signal: AbortSignal,
    work: () => Promise<T>,
  ): Promise<T> {
    let until = this.#options.clock.now() + maxWaitMs;
    const use = this.#use(device);
    const check = this.guard(device, act);
    const turn = (attempt: () => Use | DeviceBusy) =>
      this.#turn(
        signal,
        (busy) => {
          const now = this.#options.clock.now();
          if (use.taken || use.opening) until = now + maxWaitMs;
          const person = busy.session === undefined && desktopId(device);
          return person ? personMs : until - now;
        },
        () => {
          check();
          return attempt();
        },
      );
    await turn(() => this.#claim(use, session));
    try {
      await turn(() => this.#begin(device, use, act));
      try {
        return await work();
      } finally {
        use.isActing = false;
        use.actedAt = this.#options.clock.now();
      }
    } finally {
      use.calls--;
      this.#update();
    }
  }

  #claim(use: Use, session: string): Use | DeviceBusy {
    const owner = this.#ownerOf(use);
    if (owner !== undefined && owner !== session) return new DeviceBusy(owner);
    if (use.session !== session) use.act = undefined;
    use.session = session;
    use.calls++;
    use.actedAt = this.#options.clock.now();
    return use;
  }

  #begin(device: string, use: Use, act: DeviceAct): Use | DeviceBusy {
    if (this.#personLeft(device, use)) return new DeviceBusy();
    if (use.isActing) return new DeviceBusy(use.session);
    use.isActing = true;
    this.#show(use, act);
    return use;
  }

  /** Asks again whenever something changed. `attempt` takes the turn at once when it is free. */
  async #turn(
    signal: AbortSignal,
    timeLeft: (busy: DeviceBusy) => number,
    attempt: () => Use | DeviceBusy,
  ): Promise<Use> {
    for (;;) {
      signal.throwIfAborted();
      const got = attempt();
      if (!(got instanceof DeviceBusy)) return got;
      const { clock } = this.#options;
      const left = timeLeft(got);
      if (left <= 0) throw got;
      const next = new Promise<void>((resolve) => {
        const go = () => {
          clock.clearTimeout(timer);
          this.#waiting.delete(go);
          signal.removeEventListener("abort", go);
          resolve();
        };
        const timer = clock.setTimeout(go, left);
        this.#waiting.add(go);
        signal.addEventListener("abort", go, { once: true });
      });
      this.#tell();
      await next;
    }
  }

  #use(device: string): Use {
    const known = this.#uses.get(device);
    if (known) return known;
    const use: Use = { calls: 0, isActing: false, actedAt: 0, touches: 0 };
    this.#uses.set(device, use);
    return use;
  }

  #show(use: Use, act: DeviceAct): void {
    use.act = act;
    use.actedAt = this.#options.clock.now();
    this.#update();
  }

  #ownerOf(use: Use): string | undefined {
    if (use.taken || !use.session || use.calls > 0) return use.session;
    const isKept = this.#options.clock.now() - use.actedAt < keepMs;
    return isKept && this.#options.isWorking(use.session) ? use.session : undefined;
  }

  /** The milliseconds until the agent goes on, or 0 when no person uses the device. */
  #personLeft(device: string, use: Use): number {
    if (use.taken || use.opening || this.#options.isHeld(device)) return personMs;
    if (use.touchedAt === undefined) return 0;
    return Math.max(0, use.touchedAt + personMs - this.#options.clock.now());
  }

  #update(): void {
    const now = this.#options.clock.now();
    for (const [device, use] of this.#uses) {
      if (use.touchedAt !== undefined && this.#options.isHeld(device)) use.touchedAt = now;
      if (!this.#personLeft(device, use)) use.touchedAt = undefined;
      if (!this.#ownerOf(use)) use.session = use.act = undefined;
      if (!use.isActing && now - use.actedAt >= showMs) use.act = undefined;
    }
    this.#tell();
    for (const go of this.#waiting) go();
  }

  #tell(): void {
    this.#options.changed();
    const uses = [...this.#uses.values()];
    if (this.#timer !== undefined || !uses.some((use) => use.session || use.touchedAt)) return;
    this.#timer = this.#options.clock.setTimeout(() => {
      this.#timer = undefined;
      this.#update();
    }, checkMs);
  }
}
