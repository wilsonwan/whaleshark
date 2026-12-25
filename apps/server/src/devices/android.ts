import { randomInt } from "node:crypto";
import type { Readable } from "node:stream";
import type { Device } from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import { Adb, AdbRefused, AdbUnreachable, type TrackedDevice } from "./adb.ts";
import { titleOf } from "./android-avds.ts";
import { AndroidEmulators, offId, type EmulatorComputer } from "./android-emulators.ts";
import { detailsCommand, readDetails, type Details } from "./android-details.ts";
import { AndroidPhones, describePhones } from "./android-phones.ts";
import { AndroidPairing } from "./android-pairing.ts";
import { adbPortOf, findAdb, startAdb, type Environment } from "./android-tools.ts";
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
  turnSeconds,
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
import { scrcpyPaste, scrcpyVideo, turnCommand } from "./scrcpy.ts";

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

const byName = new Intl.Collator("en", { numeric: true });
const inOrder = (a: Device, b: Device) =>
  byName.compare(a.name, b.name) || byName.compare(a.id, b.id);

/** Android emulators and phones, through adb. */
export class Android implements DevicePlatform {
  readonly #options: AndroidOptions;
  #adb: Adb | undefined;
  #loggedProblem: string | undefined;
  readonly video?: DevicePlatform["video"];
  readonly emulators: AndroidEmulators;
  readonly phones: AndroidPhones;
  readonly pairing: AndroidPairing;
  /** Where adb reaches each phone, or did the last time. */
  readonly #phones = new Map<string, string>();

  constructor(options: AndroidOptions) {
    this.#options = options;
    const { videoProgram } = options;
    this.emulators = new AndroidEmulators({
      ...options,
      run: (serial, command) => this.#say(serial, command),
    });
    this.phones = new AndroidPhones({
      notes: options.notes,
      run: (phone, command) => this.#say(phone, command),
    });
    this.pairing = new AndroidPairing({ adb: () => this.#reached(), clock: options.clock });
    if (videoProgram)
      this.video = (device: string, quality: VideoQuality, sink: VideoSink) =>
        scrcpyVideo({
          adb: this.#reached(),
          program: videoProgram,
          serial: this.#serialOf(device),
          quality,
          sink,
          isPhone: this.#phones.has(device),
          turn: () => this.#turn(device),
        });
  }

  #serialOf(device: string): string {
    const serial = emulator.test(device) ? device : this.#phones.get(device);
    if (serial === undefined) throw new AdbRefused("This device is not connected");
    return serial;
  }

  #run(device: string, command: string, maxBytes: number, withinMs?: number): Promise<Buffer> {
    return this.#reached().run(this.#serialOf(device), command, maxBytes, withinMs);
  }

  /** What an agent needs before it looks at a phone or acts on it. */
  async #ready(device: string, isActing: boolean): Promise<void> {
    if (this.#phones.has(device)) await this.phones.ready(device, isActing);
  }

  async #turn(device: string): Promise<void> {
    if (this.#phones.has(device)) await this.phones.turn(device);
    else await this.#say(device, turnCommand);
  }

  async picture(device: string): Promise<Uint8Array> {
    return this.#run(device, "screencap -p", maxImageBytes);
  }

  async photo(device: string): Promise<Photo> {
    await this.#ready(device, false);
    return readPhoto(await this.#run(device, "screencap", maxPhotoBytes));
  }

  async #say(device: string, command: string, withinMs?: number): Promise<string> {
    const printed = await this.#run(device, command, maxPrintedBytes, withinMs);
    return printed.toString("utf8");
  }

  async read(device: string): Promise<DeviceScreen> {
    await this.#ready(device, false);
    const run = randomInt(0x7fff_ffff).toString(16);
    const [size, printed] = await Promise.all([
      this.#say(device, sizeCommand).then(readSize),
      this.#say(device, readCommand(run), readMs),
    ]);
    return readScreen(printed, size);
  }

  async act(device: string, action: DeviceAction): Promise<void> {
    await this.#ready(device, true);
    if (action.type === "rotate") {
      await this.#turn(device);
      await this.#say(device, `sleep ${turnSeconds}`);
      return;
    }
    const needsSize = action.type === "text" ? action.at !== undefined : action.type !== "key";
    const size = needsSize
      ? readSize(await this.#say(device, sizeCommand))
      : { width: 1, height: 1 };
    await this.#say(device, actionCommand(action, size), actMs);
    if (action.type !== "text" || canBeTyped(action.text)) return;
    const { videoProgram } = this.#options;
    if (!videoProgram)
      throw new DeviceRefused("Only short text with plain letters can be typed on this computer.");
    await scrcpyPaste(this.#reached(), videoProgram, this.#serialOf(device), action.text);
  }

  async install(device: string, file: Readable, size: number, signal: AbortSignal): Promise<void> {
    const socket = await this.#reached().device(
      this.#serialOf(device),
      `exec:${installCommand(size)}`,
    );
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
    await this.#ready(device, true);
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
      const phones = describePhones(
        list.filter(({ serial }) => !emulator.test(serial)),
        known,
      );
      for (const { device, serial } of phones) this.#phones.set(device.id, serial);
      changed(
        "ready",
        [
          ...describeEmulators(
            list.filter(({ serial }) => emulator.test(serial)),
            known,
            emulators,
          ),
          ...phones.map(({ device }) => device).sort(inOrder),
        ],
        emulators.found,
      );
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
        if (known.get(serial)?.hasStarted && emulator.test(serial)) emulators.booted(serial);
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
            list = next;
            emulators.runs(
              new Set(list.map(({ serial }) => serial).filter((serial) => emulator.test(serial))),
            );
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

const settingsOf = (settings: Device["settings"]) =>
  settings && { settings, ...(settings.size === "tablet" && { isTablet: true as const }) };

function describeEmulators(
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
        mark: details?.mark,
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
        mark: undefined,
        isReady: false,
      })),
  ];
  const kind = { kind: "emulator", platform: "android" } as const;
  return [
    ...running.map(({ serial, title, version, settings, mark, isReady }): Device => {
      const isStopping = emulators.isStopping(serial);
      return {
        id: serial,
        name: title,
        ...kind,
        ...(version && { version }),
        state: isStopping ? "off" : isReady ? "ready" : "starting",
        ...(isStopping && { isStopping }),
        ...(mark && { mark }),
        ...settingsOf(settings),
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
        ...settingsOf(avd.settings),
        ...(failures.has(avd.name) && { failure: failures.get(avd.name) }),
      })),
  ].sort(inOrder);
}
