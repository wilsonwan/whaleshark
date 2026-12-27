import { open } from "node:fs/promises";
import {
  maxBuildProblemLength,
  type Device,
  type DeviceBuild,
  type DeviceList,
} from "@whaleshark/protocol";
import type { StoredBuild } from "../builds/builds.ts";
import { isSystemError } from "../exit.ts";
import type { SessionClock } from "../timeline.ts";
import type { DeviceUses } from "./device-use.ts";
import { StartCancelled, type EmulatorStarts } from "./emulator-starts.ts";
import { DeviceRefused, type DevicePlatform } from "./platform.ts";

/** Without a graphics card a first start takes minutes. */
const readyMs = 5 * 60_000;

export interface BuildOpensOptions {
  platform: DevicePlatform;
  clock: SessionClock;
  uses: DeviceUses;
  starts: EmulatorStarts;
  /** Follows the devices until `stop`, and tells each change. */
  follow: (changed: (list: DeviceList) => void) => {
    list: Promise<DeviceList>;
    stop: () => void;
  };
  /** What `of` gives may be different now. */
  changed(): void;
  log(line: string): void;
}

interface Opening {
  device: string;
  app: string;
  /** The id of the device before it started. */
  before: string;
  build: DeviceBuild & { seq: number };
  /** Fires when another build is opened there, or the server stops. */
  end: AbortController;
}

/** The order in which a build looks for its device. Undefined where it cannot be opened. */
function rankOf({ kind, state, use, isStopping }: Device, session: string): number | undefined {
  if (state === "ready") {
    if (kind === "phone") return 5;
    if (use?.session === session) return 0;
    return use ? 4 : 1;
  }
  if (kind === "phone" || isStopping) return undefined;
  if (state === "starting") return 2;
  return state === "off" ? 3 : undefined;
}

function choose(list: DeviceList, session: string, wanted: string | undefined): Device {
  const { devices, emulators } = list;
  const canStart = emulators !== undefined && !emulators.problem;
  const ranked = devices
    .map((device) => ({ device, rank: rankOf(device, session) }))
    .filter(({ device, rank }) => rank !== undefined && (canStart || device.state !== "off"))
    .sort((a, b) => a.rank! - b.rank!);
  if (wanted === undefined && ranked[0]) return ranked[0].device;
  const named = ranked.find(({ device }) => device.id === wanted);
  if (named) return named.device;
  throw new DeviceRefused(
    wanted === undefined
      ? "There is no device yet that can open it."
      : "This device cannot open it now.",
  );
}

/** Opens builds on devices for a person. Each device has the build that was opened there last. */
export class BuildOpens {
  readonly #options: BuildOpensOptions;
  readonly #openings = new Map<string, Opening>();
  #seq = 0;

  constructor(options: BuildOpensOptions) {
    this.#options = options;
  }

  of(device: string): DeviceBuild | undefined {
    return this.#openings.get(device)?.build;
  }

  /** Resolves with the device while it still starts, and `of` tells how it goes on. */
  async open(build: StoredBuild, wanted?: string): Promise<string> {
    const { follow, starts } = this.#options;
    const { list, stop } = follow(() => {});
    let opening: Opening | undefined;
    try {
      const device = choose(await list, build.session, wanted);
      opening = {
        device: device.id,
        app: build.app,
        before: device.offId ?? device.id,
        build: { id: build.id, state: "starting", seq: ++this.#seq },
        end: new AbortController(),
      };
      this.#place(opening, device.id);
      const { device: id, started } = await starts.start(device.id);
      this.#place(opening, id);
      void this.#finish(opening, build, started, stop);
      return id;
    } catch (error) {
      if (opening) this.#remove(opening);
      stop();
      throw error;
    }
  }

  forget(device: string, exceptApp?: string): void {
    const opening = this.#openings.get(device);
    if (opening?.build.state === "open" && opening.app !== exceptApp) this.#remove(opening);
  }

  /** Forgets those on devices that are not there any more. */
  keep(devices: ReadonlySet<string>): void {
    for (const [device, { build }] of this.#openings)
      if (!devices.has(device) && (build.state === "open" || build.state === "failed"))
        this.#openings.delete(device);
  }

  stop(): void {
    for (const { end } of this.#openings.values()) end.abort();
    this.#openings.clear();
  }

  async #finish(
    opening: Opening,
    build: StoredBuild,
    started: Promise<string>,
    stop: () => void,
  ): Promise<void> {
    const { platform, uses } = this.#options;
    const { signal } = opening.end;
    let release: (() => void) | undefined;
    try {
      const device = await started;
      this.#place(opening, device);
      signal.throwIfAborted();
      await this.#ready(opening);
      signal.throwIfAborted();
      release = uses.holdForBuild(device);
      this.#tell(opening, { id: build.id, state: "installing" });
      const handle = await open(build.file).catch((error: unknown) => {
        if (isSystemError(error) && error.code === "ENOENT")
          throw new DeviceRefused("This build is not kept any more.");
        throw error;
      });
      try {
        signal.throwIfAborted();
        const bytes = handle.createReadStream({ autoClose: false });
        await platform.install(device, bytes, build.size, signal);
      } finally {
        await handle.close();
      }
      signal.throwIfAborted();
      await platform.open(device, { app: build.app, isFresh: true });
      signal.throwIfAborted();
      uses.touched(device);
      this.#tell(opening, { id: build.id, state: "open" });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof StartCancelled) return this.#remove(opening);
      const isKnown = error instanceof DeviceRefused;
      if (!isKnown) this.#options.log(`Could not open a build: ${(error as Error).message}`);
      const problem = isKnown ? error.message : "The device did not answer.";
      this.#tell(opening, {
        id: build.id,
        state: "failed",
        problem: problem.slice(0, maxBuildProblemLength),
      });
    } finally {
      release?.();
      stop();
    }
  }

  /** Rejects when the device ends, or is not ready after some minutes. */
  #ready(opening: Opening): Promise<void> {
    const { clock, follow } = this.#options;
    const { device, before } = opening;
    const { signal } = opening.end;
    let wasThere = false;
    let done = () => {};
    return new Promise<void>((resolve, reject) => {
      const look = ({ devices }: DeviceList) => {
        const found = devices.find(({ id }) => id === device);
        if (found?.state === "ready") resolve();
        else if (!found && wasThere) {
          this.#place(opening, before);
          reject(new DeviceRefused("The device did not start."));
        }
        wasThere ||= found !== undefined;
      };
      const { list, stop } = follow(look);
      const abort = () => reject(signal.reason as Error);
      signal.addEventListener("abort", abort, { once: true });
      const timer = clock.setTimeout(
        () => reject(new DeviceRefused("The device takes too long to start.")),
        readyMs,
      );
      done = () => {
        stop();
        clock.clearTimeout(timer);
        signal.removeEventListener("abort", abort);
      };
      void list.then(look);
    }).finally(() => done());
  }

  #place(opening: Opening, device: string): void {
    const other = this.#openings.get(device);
    if (other === opening || opening.end.signal.aborted) return;
    if (other && other.build.seq > opening.build.seq) {
      opening.end.abort();
      this.#remove(opening);
      return;
    }
    other?.end.abort();
    if (this.#openings.get(opening.device) === opening) this.#openings.delete(opening.device);
    opening.device = device;
    this.#openings.set(device, opening);
    this.#options.changed();
  }

  #tell(opening: Opening, build: DeviceBuild): void {
    opening.build = { ...build, seq: opening.build.seq };
    this.#options.changed();
  }

  #remove(opening: Opening): void {
    if (this.#openings.get(opening.device) !== opening) return;
    this.#openings.delete(opening.device);
    this.#options.changed();
  }
}
