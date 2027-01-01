import { randomInt } from "node:crypto";
import type { Readable } from "node:stream";
import type {
  DeviceConditions,
  DeviceConditionChange,
  Device,
  EmulatorSettings,
  DeviceSetup,
} from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import { Adb, AdbRefused, AdbUnreachable, type TrackedDevice } from "./adb.ts";
import { titleOf } from "./android-avds.ts";
import {
  AndroidEmulators,
  offId,
  thisComputer,
  type EmulatorComputer,
} from "./android-emulators.ts";
import { detailsCommand, readDetails, type Details } from "./android-details.ts";
import { AndroidPhones, describePhones } from "./android-phones.ts";
import { AndroidPairing } from "./android-pairing.ts";
import { androidConditions, type ConditionTarget } from "./android-conditions.ts";
import { emulatorCommand, sdkTool, videoTool } from "./android-helpers.ts";
import { adbPortOf, findAdb, findEmulator, startAdb, type Environment } from "./android-tools.ts";
import type { ToolPart } from "./android-catalogue.ts";
import { AndroidSetup, ownSdk } from "./android-setup.ts";
import type { DownloadSource } from "../dictation/download-source.ts";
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
  type FoundEmulators,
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
  /** Holds the tools that this server installs. */
  ownTools: string;
  /** Where the tools come from, when that is not Google. */
  source?: DownloadSource;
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
  readonly setup: AndroidSetup;
  #hasAdb = false;
  readonly #videos = new Set<VideoSink>();
  readonly #locations = new Map<string, NonNullable<DeviceConditions["location"]>>();
  readonly #changes = new Map<string, Promise<unknown>>();
  /** Where adb reaches each phone, or did the last time. */
  readonly #phones = new Map<string, string>();

  constructor(options: AndroidOptions) {
    this.#options = options;
    const { videoProgram } = options;
    const computer = options.computer ?? thisComputer();
    this.emulators = new AndroidEmulators({
      ...options,
      computer,
      ownSdk: ownSdk(options.ownTools),
      run: (serial, command) => this.#say(serial, command),
    });
    this.phones = new AndroidPhones({
      notes: options.notes,
      run: (phone, command) => this.#say(phone, command),
    });
    this.pairing = new AndroidPairing({ adb: () => this.#reached(), clock: options.clock });
    this.setup = new AndroidSetup({
      ...options,
      folder: options.ownTools,
      freeDisk: (folder) => computer.freeDisk(folder),
      missing: async () => {
        await this.emulators.look();
        this.#hasAdb ||= (await this.#findAdb()) !== undefined;
        return this.#missing();
      },
      versions: () => this.emulators.found?.versions ?? [],
      installed: (isForEmulators, emulator) => this.#installed(isForEmulators, emulator),
    });
    if (videoProgram)
      this.video = (device: string, quality: VideoQuality, sink: VideoSink) => {
        const video = scrcpyVideo({
          adb: this.#reached(),
          program: videoProgram,
          serial: this.#serialOf(device),
          quality,
          sink: {
            size: (size) => sink.size(size),
            picture: (picture) => sink.picture(picture),
            ended: (problem) => {
              this.#videos.delete(sink);
              sink.ended(problem);
            },
          },
          isPhone: this.#phones.has(device),
          turn: () => this.#turn(device),
        });
        this.#videos.add(sink);
        return {
          ...video,
          stop: () => {
            this.#videos.delete(sink);
            video.stop();
          },
        };
      };
  }

  watchSetup(changed: (setup?: DeviceSetup) => void) {
    const tell = () => changed(this.setup.state(this.#missing()));
    const stop = this.setup.watch(tell);
    tell();
    return stop;
  }

  async helpers() {
    const { home, ownTools, videoProgram } = this.#options;
    const env = await this.#options.environment();
    const sdk = ownSdk(ownTools);
    const [adb, emulator, attached] = await Promise.all([
      findAdb(env, home, sdk),
      findEmulator(env, home, sdk),
      new Adb(adbPortOf(env)).say("devices", 1000).then(
        (r) => (r.isDone ? r.text : undefined),
        () => undefined,
      ),
    ]);
    return Promise.all([
      sdkTool("adb", adb, env, attached !== undefined),
      sdkTool(
        "emulator",
        emulator,
        env,
        /^emulator-\d+\s/m.test(attached ?? "") || this.emulators.own.length > 0,
      ),
      videoTool(videoProgram, this.#videos.size > 0),
    ]);
  }

  async conditions(device: string, change: DeviceConditionChange | undefined, check: () => void) {
    const serial = this.#serialOf(device);
    const phone = this.#phones.has(device);
    const work = async () => {
      const { notes } = this.#options;
      const verify = () => {
        check();
        if (this.#serialOf(device) !== serial)
          throw new DeviceRefused("The device changed. Open the screen again.");
      };
      verify();
      const target: ConditionTarget = {
        run: (command) => {
          verify();
          return this.#say(device, command);
        },
        emulator: !phone,
        check: verify,
        location: this.#locations.get(device),
      };
      if (phone) {
        target.remember = (change, current) => {
          const display = notes.values.display ?? {};
          const before = display[device] ?? {};
          if (before[change.kind] === undefined)
            notes.set({
              display: { ...display, [device]: { ...before, [change.kind]: current[change.kind] } },
            });
        };
      } else {
        const env = await this.#options.environment();
        const adb = await findAdb(env, this.#options.home, ownSdk(this.#options.ownTools));
        if (adb)
          target.console = (...args) => {
            verify();
            return emulatorCommand(adb, env, serial, args);
          };
      }
      const result = await androidConditions(target, change);
      if (result.location) this.#locations.set(device, result.location);
      return result;
    };
    const task = phone
      ? this.phones.duringDisplayChange(work)
      : (this.#changes.get(device) ?? Promise.resolve()).then(work);
    const settled = task.catch(() => {});
    this.#changes.set(device, settled);
    try {
      return await task;
    } catch (error) {
      if (error instanceof DeviceRefused) throw error;
      throw new DeviceRefused(
        "Could not " + (change ? "change" : "read") + " this device’s settings. Try again.",
      );
    } finally {
      if (this.#changes.get(device) === settled) this.#changes.delete(device);
    }
  }

  async #findAdb(): Promise<string | undefined> {
    const { home, ownTools } = this.#options;
    return findAdb(await this.#options.environment(), home, ownSdk(ownTools));
  }

  #missing(): ToolPart[] {
    return [...(this.#hasAdb ? [] : (["adb"] as const)), ...this.emulators.missing];
  }

  /** Makes the emulator that it was for, or the first one, so that there is one to start. */
  async #installed(isForEmulators: boolean, wanted?: EmulatorSettings): Promise<void> {
    const { emulators } = this;
    await emulators.look();
    const version = emulators.found?.versions?.[0];
    if (wanted) await emulators.create(wanted);
    else if (isForEmulators && !emulators.avds.length && version)
      await emulators.create({ size: "phone", version });
  }

  #foundEmulators(): FoundEmulators | undefined {
    const { found } = this.emulators;
    const canMake = found?.versions?.length && !found.problem;
    return canMake && this.setup.hasMoreVersions ? { ...found, hasMoreVersions: true } : found;
  }

  #serialOf(device: string): string {
    const serial = emulator.test(device)
      ? device
      : (this.#phones.get(device) ?? this.emulators.own.find(({ id }) => id === device)?.serial);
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
    const input = async () => {
      await this.#say(device, actionCommand(action, size), actMs);
    };
    if (action.type !== "text" || canBeTyped(action.text)) return input();
    const { videoProgram } = this.#options;
    if (!videoProgram)
      throw new DeviceRefused("Only short text with plain letters can be typed on this computer.");
    await scrcpyPaste(this.#reached(), videoProgram, this.#serialOf(device), action.text, input);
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
      signal.throwIfAborted();
      await pipeline(file, socket, { end: false, signal: limit }).catch(() => {});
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
    let tools: PlatformTools | undefined;
    const tellWith = (devices: Device[]) => {
      if (tools) changed(tools, devices, this.#foundEmulators(), this.setup.state(this.#missing()));
    };

    const asking = new Map<string, symbol>();
    const answered = new Set<string>();
    let isHeldBack = true;
    let holdTimer: unknown;
    const tell = () => {
      if (tools !== "ready") return tellWith([]);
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
      this.#phones.clear();
      for (const { device, serial } of phones) this.#phones.set(device.id, serial);
      const android = [
        ...describeEmulators(
          list.filter(({ serial }) => emulator.test(serial)),
          known,
          emulators,
        ),
        ...phones.map(({ device }) => device).sort(inOrder),
      ];
      for (const id of this.#locations.keys())
        if (!android.some((d) => d.id === id && d.state === "ready")) this.#locations.delete(id);
      tellWith(android);
    };
    const release = () => {
      isHeldBack = false;
      tell();
    };
    const ask = async (serial: string, adb: Adb) => {
      if (asking.has(serial)) return;
      const request = Symbol();
      asking.set(serial, request);
      const isThere = () =>
        !isStopped &&
        asking.get(serial) === request &&
        list.some((row) => row.serial === serial && row.state === "device");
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
      if (asking.get(serial) === request) asking.delete(serial);
    };

    const track = async (): Promise<PlatformTools> => {
      const env = await this.#options.environment();
      const adb = new Adb(adbPortOf(env));
      await emulators.look();
      if (isStopped) return "ready";
      const follow = () =>
        adb.track(
          (next) => {
            if (isStopped) return;
            tools = "ready";
            this.#hasAdb = true;
            list = next;
            for (const serial of asking.keys())
              if (!next.some((row) => row.serial === serial && row.state === "device"))
                asking.delete(serial);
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
            if (isStopped) return;
            asking.clear();
            answered.clear();
            known.clear();
            list = list.filter(({ serial }) => emulator.test(serial));
            tell();
            timer = clock.setTimeout(begin, askAgainMs);
          },
        );
      this.#adb = adb;
      try {
        stopTracking = await follow();
      } catch (error) {
        if (!(error instanceof AdbUnreachable)) throw error;
        const program = await this.#findAdb();
        this.#hasAdb = program !== undefined;
        if (!program) return "missing";
        if (isStopped) return "ready";
        await startAdb(program, env);
        if (isStopped) return "ready";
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
      if (isStopped) return;
      void track()
        .catch((error: unknown): PlatformTools => {
          this.#logOnce(`Could not follow Android devices: ${(error as Error).message}`);
          return "failed";
        })
        .then((next) => {
          if (isStopped || next === "ready") return;
          tools = next;
          tell();
          timer = clock.setTimeout(begin, trackAgainMs);
        });
    };
    const stopSetup = this.setup.watch(tell);
    begin();
    return () => {
      isStopped = true;
      stopSetup();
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
      const started = own.find((each) => each.serial === serial);
      const name = details?.avd || started?.avd.name || "";
      const avd = avds.find((each) => each.name === name) ?? started?.avd;
      return {
        id: started?.id ?? serial,
        serial,
        name,
        offId: avd && offId(avd),
        title: avd?.title ?? titleOf(name),
        version: details?.version ?? avd?.version,
        settings: avd?.settings,
        mark: details?.mark,
        isReady: state === "device" && details?.hasStarted === true,
      };
    }),
    ...own
      .filter(({ serial }) => !seen.has(serial))
      .map(({ serial, avd, id }) => ({
        ...avd,
        offId: offId(avd),
        id,
        serial,
        version: avd.version,
        settings: avd.settings,
        mark: undefined,
        isReady: false,
      })),
  ];
  const kind = { kind: "emulator", platform: "android" } as const;
  return [
    ...running.map(({ id, offId, serial, title, version, settings, mark, isReady }): Device => {
      const isStopping = emulators.isStopping(serial);
      return {
        id,
        ...(offId && { offId }),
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
