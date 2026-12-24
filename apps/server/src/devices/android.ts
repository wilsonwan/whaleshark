import { maxDeviceNameLength, maxDeviceVersionLength, type Device } from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import { Adb, AdbUnreachable, type TrackedDevice } from "./adb.ts";
import { adbPortOf, findAdb, startAdb, type Environment } from "./android-tools.ts";
import type { DevicePlatform, PlatformTools, VideoQuality, VideoSink } from "./platform.ts";
import { scrcpyVideo } from "./scrcpy.ts";

const trackAgainMs = 3_000;
const askAgainMs = 1_000;
/** How long the first list waits for what each device says of itself. */
const firstAnswersMs = 1_500;
const maxImageBytes = 16 * 1024 * 1024;
const emulator = /^emulator-\d{1,5}$/;

export interface AndroidOptions {
  environment(): Promise<Environment>;
  home: string;
  clock: SessionClock;
  log(line: string): void;
  /** The file of scrcpy's server. Without it a screen is shown as single images. */
  videoProgram?: string;
}

interface Details {
  name: string;
  version?: string;
  hasStarted: boolean;
}

const clean = (text: string, limit: number) =>
  Array.from(text.replace(/[\p{Cc}\p{Cs}]/gu, "").trim())
    .slice(0, limit)
    .join("");

const detailsCommand = ["ro.boot.qemu.avd_name", "ro.build.version.release", "sys.boot_completed"]
  .map((name) => `getprop ${name}`)
  .join("; ");

export function readDetails(printed: string): Details {
  const [name = "", version = "", started = ""] = printed.split("\n").map((line) => line.trim());
  const shown = clean(version, maxDeviceVersionLength);
  return {
    name: clean(name.replaceAll("_", " "), maxDeviceNameLength) || "Android emulator",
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

  constructor(options: AndroidOptions) {
    this.#options = options;
    const { videoProgram } = options;
    if (videoProgram)
      this.video = (device: string, quality: VideoQuality, sink: VideoSink) =>
        scrcpyVideo(this.#reached(), videoProgram, device, quality, sink);
  }

  picture(device: string): Promise<Uint8Array> {
    return this.#reached().run(device, "screencap -p", maxImageBytes);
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

  watch(changed: (tools: PlatformTools, devices: readonly Device[]) => void): () => void {
    const { clock } = this.#options;
    const known = new Map<string, Details>();
    let list: TrackedDevice[] = [];
    let isStopped = false;
    let stopTracking: (() => void) | undefined;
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
      changed("ready", describe(list, known));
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
        tell();
        if (known.get(serial)?.hasStarted) break;
        await new Promise<void>((resolve) => clock.setTimeout(resolve, askAgainMs));
      }
      asking.delete(serial);
    };

    const track = async (): Promise<PlatformTools> => {
      const env = await this.#options.environment();
      const adb = new Adb(adbPortOf(env));
      const follow = () =>
        adb.track(
          (next) => {
            list = next.filter(({ serial }) => emulator.test(serial));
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
      this.#loggedProblem = undefined;
      return "ready";
    };
    const begin = () => {
      stopTracking = undefined;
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
    };
  }
}

function describe(list: readonly TrackedDevice[], known: ReadonlyMap<string, Details>): Device[] {
  return list
    .map(({ serial, state }): Device => {
      const details = known.get(serial);
      return {
        id: serial,
        name: details?.name ?? "Android emulator",
        kind: "emulator",
        platform: "android",
        ...(details?.version && { version: details.version }),
        state: state === "device" && details?.hasStarted ? "ready" : "starting",
      };
    })
    .sort((a, b) => byName.compare(a.name, b.name) || byName.compare(a.id, b.id));
}
