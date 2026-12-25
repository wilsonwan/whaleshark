import { randomInt } from "node:crypto";
import type { Readable } from "node:stream";
import { maxDeviceVersionLength, type Device } from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import { Adb, AdbUnreachable, type TrackedDevice } from "./adb.ts";
import { titleOf } from "./android-avds.ts";
import { AndroidEmulators, offId, type EmulatorComputer } from "./android-emulators.ts";
import { adbPortOf, clean, findAdb, startAdb, type Environment } from "./android-tools.ts";
import type { DeviceNotes } from "./device-notes.ts";
import { pipeline } from "node:stream/promises";
import {
  actionCommand,
  canBeTyped,
  checkInstalled,
  checkOpened,
  installCommand,
  logCommand,
  noSuchApp,
  openCommand,
  readPhoto,
} from "./android-actions.ts";
import { readCommand, readScreen, readSize, sizeCommand } from "./android-screen.ts";
import {
  DeviceRefused,
  type DeviceAction,
  type DeviceLogWish,
  type DevicePlatform,
  type DevicesChanged,
  type DeviceScreen,
  type OpenTarget,
  type Photo,
  type PlatformTools,
  type VideoQuality,
  type VideoSink,
} from "./platform.ts";
import { scrcpyPaste, scrcpyVideo } from "./scrcpy.ts";

const trackAgainMs = 3_000;
const askAgainMs = 1_000;
/** How long the first list waits for what each device says of itself. */
const firstAnswersMs = 1_500;
const maxImageBytes = 16 * 1024 * 1024;
/** Four bytes for each pixel of the largest screens. */
const maxPhotoBytes = 64 * 1024 * 1024;
const maxPrintedBytes = 4 * 1024 * 1024;
/** `uiautomator` waits up to 10 seconds for a screen at rest, and is asked twice. */
const readMs = 30_000;
const openMs = 30_000;
/** A long text is typed letter by letter. */
const actMs = 30_000;
const installMs = 5 * 60_000;
const emulator = /^emulator-\d{1,5}$/;

export interface AndroidOptions {
  environment(): Promise<Environment>;
  home: string;
  clock: SessionClock;
  log(line: string): void;
  /** The file of scrcpy's server. Without it a screen is shown as single images. */
  videoProgram?: string;
  notes: DeviceNotes;
  /** Holds the emulators that this server makes. */
  ownAvds: string;
  computer?: EmulatorComputer;
}

interface Details {
  /** As its files are called. */
  avd: string;
  version?: string;
  hasStarted: boolean;
}

const detailsCommand = ["ro.boot.qemu.avd_name", "ro.build.version.release", "sys.boot_completed"]
  .map((name) => `getprop ${name}`)
  .join("; ");

export function readDetails(printed: string): Details {
  const [name = "", version = "", started = ""] = printed.split("\n").map((line) => line.trim());
  const shown = clean(version, maxDeviceVersionLength);
  return {
    avd: name,
    ...(shown && { version: shown }),
    hasStarted: started === "1",
  };
}

const byName = new Intl.Collator("en", { numeric: true });

/** Android emulators, through adb. */
export class Android implements DevicePlatform {
  readonly #options: AndroidOptions;
  #adb: Adb | undefined;
  #loggedProblem: string | undefined;
  readonly video?: DevicePlatform["video"];
  readonly emulators: AndroidEmulators;

  constructor(options: AndroidOptions) {
    this.#options = options;
    const { videoProgram } = options;
    this.emulators = new AndroidEmulators({
      ...options,
      run: (serial, command) => this.#say(serial, command),
    });
    if (videoProgram)
      this.video = (device: string, quality: VideoQuality, sink: VideoSink) =>
        scrcpyVideo(this.#reached(), videoProgram, device, quality, sink);
  }

  picture(device: string): Promise<Uint8Array> {
    return this.#reached().run(device, "screencap -p", maxImageBytes);
  }

  async photo(device: string): Promise<Photo> {
    return readPhoto(await this.#reached().run(device, "screencap", maxPhotoBytes));
  }

  async #say(device: string, command: string, withinMs?: number): Promise<string> {
    const printed = await this.#reached().run(device, command, maxPrintedBytes, withinMs);
    return printed.toString("utf8");
  }

  async read(device: string): Promise<DeviceScreen> {
    const run = randomInt(0x7fff_ffff).toString(16);
    const [size, printed] = await Promise.all([
      this.#say(device, sizeCommand).then(readSize),
      this.#say(device, readCommand(run), readMs),
    ]);
    return readScreen(printed, size);
  }

  async act(device: string, action: DeviceAction): Promise<void> {
    const needsSize = action.type === "text" ? action.at !== undefined : action.type !== "key";
    const size = needsSize
      ? readSize(await this.#say(device, sizeCommand))
      : { width: 1, height: 1 };
    await this.#say(device, actionCommand(action, size), actMs);
    if (action.type !== "text" || canBeTyped(action.text)) return;
    const { videoProgram } = this.#options;
    if (!videoProgram)
      throw new DeviceRefused("Only short text with plain letters can be typed on this computer.");
    await scrcpyPaste(this.#reached(), videoProgram, device, action.text);
  }

  async install(device: string, file: Readable, size: number, signal: AbortSignal): Promise<void> {
    const socket = await this.#reached().device(device, `exec:${installCommand(size)}`);
    const printed: Buffer[] = [];
    socket.on("data", (bytes: Buffer) => printed.push(bytes));
    const ended = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    const limit = AbortSignal.any([signal, AbortSignal.timeout(installMs)]);
    const stop = () => socket.destroy();
    limit.addEventListener("abort", stop, { once: true });
    try {
      await pipeline(file, socket, { end: false }).catch(() => {});
      await ended;
    } finally {
      limit.removeEventListener("abort", stop);
      socket.destroy();
    }
    signal.throwIfAborted();
    if (limit.aborted) throw new DeviceRefused("The device took over five minutes to install it.");
    checkInstalled(Buffer.concat(printed).toString("utf8"));
  }

  async open(device: string, target: OpenTarget): Promise<void> {
    checkOpened(await this.#say(device, openCommand(target), openMs), target);
  }

  async log(device: string, wish: DeviceLogWish): Promise<string> {
    const printed = await this.#say(device, logCommand(wish));
    if (printed.trim() === noSuchApp) throw new DeviceRefused(`The device has no app ${wish.app}.`);
    return printed;
  }

  #logOnce(problem: string): void {
    if (problem === this.#loggedProblem) return;
    this.#loggedProblem = problem;
    this.#options.log(problem);
  }

  #reached(): Adb {
    if (!this.#adb) throw new AdbUnreachable("adb does not run");
    return this.#adb;
  }

  watch(changed: DevicesChanged): () => void {
    const { clock } = this.#options;
    const { emulators } = this;
    const known = new Map<string, Details>();
    let list: TrackedDevice[] = [];
    let isStopped = false;
    let stopTracking: (() => void) | undefined;
    let stopLooking: (() => void) | undefined;
    let timer: unknown;

    const asking = new Set<string>();
    const answered = new Set<string>();
    let isHeldBack = true;
    let holdTimer: unknown;
    const tell = () => {
      if (
        isHeldBack &&
        list.some(({ serial, state }) => state === "device" && !answered.has(serial))
      )
        return;
      isHeldBack = false;
      clock.clearTimeout(holdTimer);
      changed("ready", describe(list, known, emulators), emulators.found);
    };
    const release = () => {
      isHeldBack = false;
      tell();
    };
    const ask = async (serial: string, adb: Adb) => {
      if (asking.has(serial)) return;
      asking.add(serial);
      const isThere = () =>
        !isStopped && list.some((row) => row.serial === serial && row.state === "device");
      while (isThere() && !known.get(serial)?.hasStarted) {
        const printed = await adb.run(serial, detailsCommand).catch(() => undefined);
        if (!isThere()) break;
        answered.add(serial);
        if (printed) known.set(serial, readDetails(printed.toString("utf8")));
        if (known.get(serial)?.hasStarted) emulators.booted(serial);
        tell();
        if (known.get(serial)?.hasStarted) break;
        await new Promise<void>((resolve) => clock.setTimeout(resolve, askAgainMs));
      }
      asking.delete(serial);
    };

    const track = async (): Promise<PlatformTools> => {
      const env = await this.#options.environment();
      const adb = new Adb(adbPortOf(env));
      await emulators.look();
      const follow = () =>
        adb.track(
          (next) => {
            list = next.filter(({ serial }) => emulator.test(serial));
            emulators.runs(new Set(list.map(({ serial }) => serial)));
            for (const [serial, details] of known) {
              const row = list.find((each) => each.serial === serial);
              if (!row) known.delete(serial);
              else if (row.state !== "device") known.set(serial, { ...details, hasStarted: false });
            }
            tell();
            if (isHeldBack) holdTimer ??= clock.setTimeout(release, firstAnswersMs);
            for (const { serial, state } of list) if (state === "device") void ask(serial, adb);
          },
          () => {
            timer = clock.setTimeout(begin, askAgainMs);
          },
        );
      this.#adb = adb;
      try {
        stopTracking = await follow();
      } catch (error) {
        if (!(error instanceof AdbUnreachable)) throw error;
        const program = await findAdb(env, this.#options.home);
        if (!program) return "missing";
        if (isStopped) return "ready";
        await startAdb(program, env);
        stopTracking = await follow();
      }
      if (isStopped) stopTracking();
      else stopLooking = emulators.watch(tell);
      this.#loggedProblem = undefined;
      return "ready";
    };
    const begin = () => {
      stopTracking = undefined;
      stopLooking?.();
      list = [];
      if (isStopped) return;
      void track()
        .catch((error: unknown): PlatformTools => {
          this.#logOnce(`Could not follow Android devices: ${(error as Error).message}`);
          return "failed";
        })
        .then((tools) => {
          if (isStopped || tools === "ready") return;
          changed(tools, []);
          timer = clock.setTimeout(begin, trackAgainMs);
        });
    };
    begin();
    return () => {
      isStopped = true;
      clock.clearTimeout(timer);
      clock.clearTimeout(holdTimer);
      stopTracking?.();
      stopLooking?.();
    };
  }
}

function describe(
  list: readonly TrackedDevice[],
  known: ReadonlyMap<string, Details>,
  emulators: AndroidEmulators,
): Device[] {
  const { avds, own, failures } = emulators;
  const listed = list.filter(({ serial }) => !emulators.isGone(serial));
  const seen = new Set(listed.map(({ serial }) => serial));
  const running = [
    ...listed.map(({ serial, state }) => {
      const details = known.get(serial);
      const started = own.find((each) => each.serial === serial)?.avd;
      const name = details?.avd || started?.name || "";
      const avd = avds.find((each) => each.name === name) ?? started;
      return {
        serial,
        name,
        title: avd?.title ?? titleOf(name),
        version: details?.version ?? avd?.version,
        settings: avd?.settings,
        isReady: state === "device" && details?.hasStarted === true,
      };
    }),
    ...own
      .filter(({ serial }) => !seen.has(serial))
      .map(({ serial, avd }) => ({
        ...avd,
        serial,
        version: avd.version,
        settings: avd.settings,
        isReady: false,
      })),
  ];
  const kind = { kind: "emulator", platform: "android" } as const;
  return [
    ...running.map(({ serial, title, version, settings, isReady }): Device => {
      const isStopping = emulators.isStopping(serial);
      return {
        id: serial,
        name: title,
        ...kind,
        ...(version && { version }),
        state: isStopping ? "off" : isReady ? "ready" : "starting",
        ...(isStopping && { isStopping }),
        ...(settings && { settings }),
      };
    }),
    ...avds
      .filter(({ name }) => !running.some((each) => each.name === name))
      .map((avd): Device => ({
        id: offId(avd),
        name: avd.title,
        ...kind,
        ...(avd.version && { version: avd.version }),
        state: "off",
        ...(avd.settings && { settings: avd.settings }),
        ...(failures.has(avd.name) && { failure: failures.get(avd.name) }),
      })),
  ].sort((a, b) => byName.compare(a.name, b.name) || byName.compare(a.id, b.id));
}
