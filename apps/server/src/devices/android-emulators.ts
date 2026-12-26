import { spawn, type ChildProcess } from "node:child_process";
import { constants, existsSync, readdirSync } from "node:fs";
import { access, statfs } from "node:fs/promises";
import { createServer } from "node:net";
import { totalmem } from "node:os";
import { dirname } from "node:path";
import {
  maxEmulatorVersions,
  type EmulatorProblem,
  type EmulatorSettings,
} from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import { avdFolder, readAvds, type Avd } from "./android-avds.ts";
import { findEmulator, type Environment } from "./android-tools.ts";
import { readImages, type SystemImage } from "./android-images.ts";
import type { DeviceNotes } from "./device-notes.ts";
import { GraphicsWays, type GraphicsWay } from "./graphics-ways.ts";
import { OwnAvds } from "./own-avds.ts";
import { DeviceRefused, type FoundEmulators, type PlatformEmulators } from "./platform.ts";

const lookAgainMs = 5_000;
const bootMs = 5 * 60_000;
const shutDownMs = 10_000;
const endMs = 5_000;
/** Shorter than the time that the server has to stop. */
const closeMs = 1_500;
/** adb finds emulators by itself only at these ports. */
const firstPort = 5554;
const lastPort = 5584;
/** Ways to end a process that say nothing about its graphics. */
const quietSignals = new Set<NodeJS.Signals | null>(["SIGTERM", "SIGKILL", "SIGINT", "SIGHUP"]);

const offPrefix = "avd:";
export const offId = ({ name }: Avd) => `${offPrefix}${name}`;

/** What decides whether and how emulators run on a computer. */
export interface EmulatorComputer {
  problem(): Promise<EmulatorProblem | undefined>;
  isSlow: boolean;
  /** In bytes, on the disk that holds a folder. */
  freeDisk(folder: string): Promise<number>;
}

export async function kvmProblem(path = "/dev/kvm"): Promise<EmulatorProblem | undefined> {
  try {
    await access(path, constants.R_OK | constants.W_OK);
    return undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "kvm-missing" : "kvm-closed";
  }
}

function hasGraphicsCard(): boolean {
  try {
    return readdirSync("/dev/dri").some((name) => name.startsWith("renderD"));
  } catch {
    return false;
  }
}

export function thisComputer(): EmulatorComputer {
  const { platform, arch } = process;
  const isLinux = platform === "linux";
  const isSupported = platform === "darwin" || (isLinux && arch === "x64");
  const hasNvidia = isLinux && existsSync("/proc/driver/nvidia/version");
  return {
    problem: async () => {
      if (!isSupported) return "unsupported";
      return isLinux ? kvmProblem() : undefined;
    },
    isSlow: isLinux && !hasNvidia && !hasGraphicsCard(),
    freeDisk: async (folder) => {
      const { bavail, bsize } = await statfs(folder);
      return bavail * bsize;
    },
  };
}

export interface AndroidEmulatorsOptions {
  environment: () => Promise<Environment>;
  home: string;
  clock: SessionClock;
  log: (line: string) => void;
  notes: DeviceNotes;
  ownAvds: string;
  /** The folder of the SDK that this server installs. */
  ownSdk: string;
  computer?: EmulatorComputer;
  /** Runs a command on a device. */
  run(serial: string, command: string): Promise<unknown>;
}

/** One that this server started. */
interface Own {
  id: string;
  avd: Avd;
  port: number;
  process: ChildProcess;
  way: GraphicsWay;
  hasTakenNextWay: boolean;
  hasBooted: boolean;
  isStopping: boolean;
  bootTimer: unknown;
  ended: Promise<void>;
}

/** Its memory would else be written to the disk after a crash, and it ends only after that. */
const withoutCore = 'ulimit -c 0; exec "$@"';
const sdkOf = (program: string) => dirname(dirname(program));
const portOf = (serial: string) => Number(serial.slice("emulator-".length));

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

/**
 * The emulators in the person's Android folder, of which it never changes or removes one, and those
 * that this server made.
 */
export class AndroidEmulators implements PlatformEmulators {
  readonly #options: AndroidEmulatorsOptions;
  readonly #computer: EmulatorComputer;
  readonly #own = new Map<number, Own>();
  readonly #ownAvds: OwnAvds;
  readonly #graphics: GraphicsWays;
  /** Those that ended by themselves, until the next one has their id. */
  readonly #crashed = new Set<string>();
  /** How each ended the last time, by its name, when nobody asked for that. */
  readonly failures = new Map<string, "start" | "run">();
  /** Those of others that were told to stop, each with what waits for its end. */
  readonly #stopping = new Map<string, () => void>();
  /** Those that ended here, and that adb still lists. */
  readonly #gone = new Set<string>();
  #running: ReadonlySet<string> = new Set();
  #program: string | undefined;
  #problem: EmulatorProblem | undefined;
  #changed: () => void = () => {};
  #images: readonly SystemImage[] = [];
  #looks = 0;
  #latestLook = Promise.resolve();
  avds: readonly Avd[] = [];

  constructor(options: AndroidEmulatorsOptions) {
    this.#options = options;
    this.#computer = options.computer ?? thisComputer();
    this.#ownAvds = new OwnAvds(options.ownAvds, totalmem(), (folder) =>
      this.#computer.freeDisk(folder),
    );
    this.#graphics = new GraphicsWays(options.notes, options.clock, options.log);
  }

  get found(): FoundEmulators | undefined {
    const problem = this.#problem;
    if (!this.#program && !problem) return undefined;
    return {
      ...(problem && { problem }),
      ...(this.#computer.isSlow && { isSlow: true }),
      versions: this.#images.map(({ version }) => version).slice(0, maxEmulatorVersions),
    };
  }

  /** What is missing for new ones, when the computer can run them. */
  get missing(): ("emulator" | "system")[] {
    if (this.#problem) return [];
    return [
      ...(this.#program ? [] : (["emulator"] as const)),
      ...(this.#images.length ? [] : (["system"] as const)),
    ];
  }

  /** Calls `changed` after each change to what the getters here give, until the returned function. */
  watch(changed: () => void): () => void {
    const { clock } = this.#options;
    let timer: unknown;
    const again = () => {
      timer = clock.setTimeout(() => {
        void this.look().then(() => {
          if (this.#changed !== changed) return;
          changed();
          again();
        });
      }, lookAgainMs);
    };
    this.#changed = changed;
    again();
    return () => {
      if (this.#changed === changed) this.#changed = () => {};
      clock.clearTimeout(timer);
    };
  }

  /** Resolves once the getters here give what is there now, or later. */
  look(): Promise<void> {
    return (this.#latestLook = this.#look(++this.#looks));
  }

  async #look(turn: number): Promise<void> {
    const { environment, home, ownSdk } = this.#options;
    const env = await environment();
    const [program, problem, avds, own] = await Promise.all([
      findEmulator(env, home, ownSdk),
      this.#computer.problem(),
      readAvds(avdFolder(env, home)),
      this.#ownAvds.read(),
    ]);
    const images = await readImages(program && sdkOf(program), ownSdk);
    if (turn !== this.#looks) return this.#latestLook;
    this.#images = images;
    this.#program = program;
    this.#problem = problem;
    this.avds = program ? [...avds, ...own] : [];
  }

  /** Those that this server started and that still run. */
  get own() {
    return [...this.#own.values()].map(({ port, avd, id }) => ({
      serial: `emulator-${port}`,
      avd,
      id,
    }));
  }

  isStopping(serial: string): boolean {
    return this.#stopping.has(serial) || (this.#own.get(portOf(serial))?.isStopping ?? false);
  }

  isGone(serial: string): boolean {
    return this.#gone.has(serial);
  }

  /** Takes the emulators that adb sees now. */
  runs(serials: ReadonlySet<string>): void {
    this.#running = serials;
    for (const serial of this.#gone) if (!serials.has(serial)) this.#gone.delete(serial);
    for (const [serial, ended] of this.#stopping) if (!serials.has(serial)) ended();
  }

  booted(serial: string): void {
    const own = this.#own.get(portOf(serial));
    if (!own || own.hasBooted) return;
    own.hasBooted = true;
    this.#options.clock.clearTimeout(own.bootTimer);
  }

  memoryFor(device: string): number {
    return this.#find(device).memory;
  }

  async start(device: string, signal?: AbortSignal): Promise<string> {
    const avd = this.#find(device);
    const program = this.#program;
    if (!program) throw new DeviceRefused("This computer has no program that runs emulators.");
    const env = await this.#options.environment();
    const port = await this.#freePort();
    signal?.throwIfAborted();
    this.failures.delete(avd.name);
    const own = this.#spawn({ program, env, avd, port, way: this.#graphics.next() }, false);
    this.#changed();
    return own.id;
  }

  #ownFor(device: string): Own | undefined {
    return [...this.#own.values()].find(({ id }) => id === device);
  }

  async stop(device: string): Promise<void> {
    const own = this.#ownFor(device);
    if (own) return this.#stopOwn(own);
    await this.#stopOther(device);
  }

  offIdOf(device: string): string | undefined {
    const own = this.#ownFor(device);
    return own && offId(own.avd);
  }

  async hasCrashed(device: string, withinMs: number): Promise<boolean> {
    const own = this.#ownFor(device);
    if (own && !own.isStopping) await this.#within(own.ended, withinMs);
    return this.#crashed.has(device);
  }

  async create(settings: EmulatorSettings): Promise<string> {
    const name = await this.#ownAvds.create(settings, this.#imageOf(settings), this.#titles());
    await this.look();
    this.#changed();
    return `${offPrefix}${name}`;
  }

  async change(device: string, settings: EmulatorSettings): Promise<void> {
    const avd = this.#findOwn(device);
    const titles = this.#titles().filter((title) => title !== avd.title);
    await this.#ownAvds.change(avd, settings, this.#imageOf(settings), titles);
    this.failures.delete(avd.name);
    await this.look();
    this.#changed();
  }

  async delete(device: string): Promise<void> {
    const { name } = this.#findOwn(device);
    await this.#ownAvds.delete(name);
    this.failures.delete(name);
    await this.look();
    this.#changed();
  }

  async close(): Promise<void> {
    await Promise.all([...this.#own.values()].map((own) => this.#end(own, closeMs)));
  }

  #find(device: string): Avd {
    const avd = this.avds.find((each) => offId(each) === device);
    if (!avd) throw new DeviceRefused("This emulator is not there any more.");
    return avd;
  }

  #findOwn(device: string): Avd {
    const avd = this.#find(device);
    if (!avd.settings)
      throw new DeviceRefused("Whaleshark did not make this emulator, so it leaves it as it is.");
    if (this.own.some((each) => each.avd.name === avd.name))
      throw new DeviceRefused("This emulator runs. Stop it first.");
    return avd;
  }

  #imageOf({ version }: EmulatorSettings): SystemImage {
    const image = this.#images.find((each) => each.version === version);
    if (!image) throw new DeviceRefused(`This computer does not have Android ${version}.`);
    return image;
  }

  #titles(): string[] {
    return this.avds.map(({ title }) => title);
  }

  async #freePort(): Promise<number> {
    for (let port = firstPort; port <= lastPort; port += 2) {
      if (this.#own.has(port) || this.#running.has(`emulator-${port}`)) continue;
      if ((await isFree(port)) && (await isFree(port + 1))) return port;
    }
    throw new DeviceRefused("Too many emulators run on this computer.");
  }

  #spawn(
    start: { program: string; env: Environment; avd: Avd; port: number; way: GraphicsWay },
    hasTakenNextWay: boolean,
  ): Own {
    const { clock, log } = this.#options;
    const { program, env, avd, port, way } = start;
    const sdk = sdkOf(program);
    const serial = `emulator-${port}`;
    const child = spawn(
      "/bin/sh",
      [
        "-c",
        withoutCore,
        "sh",
        program,
        "-avd",
        avd.name,
        "-port",
        String(port),
        "-gpu",
        way,
        "-no-window",
        "-no-audio",
        "-no-boot-anim",
        "-no-metrics",
        "-no-snapshot",
      ],
      {
        env: { ...env, ANDROID_AVD_HOME: avd.folder, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk },
        stdio: "ignore",
      },
    );
    let hasEnded = () => {};
    const own: Own = {
      id: avd.settings ? `${serial}:${avd.name}` : serial,
      avd,
      port,
      process: child,
      way,
      hasTakenNextWay,
      hasBooted: false,
      isStopping: false,
      bootTimer: clock.setTimeout(() => {
        log("An emulator did not start in time");
        this.failures.set(avd.name, "start");
        void this.#end(own);
      }, bootMs),
      ended: new Promise((resolve) => (hasEnded = resolve)),
    };
    this.#own.set(port, own);
    this.#crashed.delete(own.id);
    const end = (code: number | null, signal: NodeJS.Signals | null) => {
      if (this.#own.get(port) !== own) return;
      this.#own.delete(port);
      clock.clearTimeout(own.bootTimer);
      const isCrash = signal ? !quietSignals.has(signal) : (code ?? 0) >= 128;
      if (!own.isStopping) {
        if (code !== 0)
          log(`An emulator with the graphics ${way} ended by itself: ${signal ?? `code ${code}`}`);
        const next = isCrash ? this.#graphics.afterCrash(way) : undefined;
        if (next && !own.hasBooted && !hasTakenNextWay) this.#spawn({ ...start, way: next }, true);
        else if (isCrash || !own.hasBooted) {
          this.failures.set(avd.name, own.hasBooted ? "run" : "start");
          this.#crashed.add(own.id);
        }
      }
      if (this.#running.has(serial) && !this.#own.has(port)) this.#gone.add(serial);
      hasEnded();
      this.#changed();
    };
    child.once("error", () => end(1, null));
    child.once("exit", end);
    return own;
  }

  async #stopOwn(own: Own): Promise<void> {
    if (own.isStopping) return own.ended;
    own.isStopping = true;
    this.#changed();
    if (own.hasBooted) {
      this.#shutDown(own.port);
      if (await this.#within(own.ended, shutDownMs)) return;
    }
    await this.#end(own);
  }

  async #end(own: Own, withinMs = endMs): Promise<void> {
    own.isStopping = true;
    own.process.kill("SIGTERM");
    if (await this.#within(own.ended, withinMs)) return;
    own.process.kill("SIGKILL");
    await own.ended;
  }

  async #stopOther(serial: string): Promise<void> {
    if (!this.#running.has(serial) || this.#stopping.has(serial)) return;
    const ended = new Promise<void>((resolve) => this.#stopping.set(serial, resolve));
    this.#changed();
    try {
      this.#shutDown(portOf(serial));
      if (!(await this.#within(ended, shutDownMs)))
        throw new DeviceRefused("The emulator does not stop. Stop it where it was started.");
    } finally {
      this.#stopping.delete(serial);
      this.#changed();
    }
  }

  /** The answer is often cut off, as the device goes away. */
  #shutDown(port: number): void {
    void this.#options.run(`emulator-${port}`, "reboot -p").catch(() => {});
  }

  async #within(ended: Promise<void>, ms: number): Promise<boolean> {
    const { clock } = this.#options;
    let timer: unknown;
    const late = new Promise<false>((resolve) => {
      timer = clock.setTimeout(() => resolve(false), ms);
    });
    const isOver = await Promise.race([ended.then(() => true), late]);
    clock.clearTimeout(timer);
    return isOver;
  }
}
