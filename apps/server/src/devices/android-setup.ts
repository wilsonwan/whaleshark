import { createHash } from "node:crypto";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  maxEmulatorVersions,
  maxToolsTerms,
  sameEmulatorSettings,
  type DeviceSetup,
  type DeviceToolsOffer,
  type EmulatorSettings,
  type MoreVersion,
} from "@whaleshark/protocol";
import type { DownloadSource } from "../dictation/download-source.ts";
import { DownloadCancelled, DownloadError, Downloader } from "../dictation/downloads.ts";
import { ModelFiles } from "../dictation/model-files.ts";
import { makePrivateFolder } from "../dictation/private-folder.ts";
import { isSystemError } from "../exit.ts";
import type { SessionClock } from "../timeline.ts";
import { unpackZip } from "../unpack.ts";
import {
  hasTools,
  readCatalogue,
  type AndroidCatalogue,
  type Host,
  type ToolPackage,
  type ToolPart,
  type Tools,
} from "./android-catalogue.ts";
import { neededDisk } from "./own-avds.ts";
import { DeviceRefused, type PlatformSetup } from "./platform.ts";

const keepCatalogueMs = 60 * 60_000;
const tellMs = 1_000;
const progressSteps = 1_000;
/** The waits before it goes on after the connection was lost, until some bytes came again. */
const againMs = [5_000, 15_000, 45_000, 120_000];
/** How much more the packages take unpacked, as measured on 2026-12-25: 2.4 to 3.5 times. */
const unpackedRate = 3.4;
/** What an emulator takes once it has been used a little. */
const usedDisk = 4 * 1024 ** 3;
/** The speed is that of about the last ten seconds. */
const speedMs = 10_000;

const inGigabytes = (bytes: number) => Math.ceil(bytes / 1024 ** 3);

export interface AndroidSetupOptions {
  /** Holds the SDK of this server and what is being downloaded. */
  folder: string;
  clock: SessionClock;
  log: (line: string) => void;
  host?: Host;
  source?: DownloadSource;
  /** In bytes, on the disk that holds a folder. */
  freeDisk(folder: string): Promise<number>;
  /** What is missing here for real phones, and for emulators when the computer can run them. */
  missing(): Promise<ToolPart[]>;
  /** The versions of Android that are here for new emulators. */
  versions(): readonly string[];
  /** Everything of an offer is there now, also for the emulator that it was for. */
  installed(isForEmulators: boolean, emulator?: EmulatorSettings): Promise<void>;
}

export const ownSdk = (folder: string) => join(folder, "sdk");

const kindOf = (parts: readonly ToolPart[]): DeviceSetup["for"] =>
  parts.includes("emulator") || parts.includes("system") ? "emulators" : "phones";

const sizeOf = (packages: readonly ToolPackage[]) =>
  packages.reduce((sum, { bytes }) => sum + bytes, 0);

/** How long the rest takes at the speed of the last seconds. */
class Speed {
  readonly #clock: SessionClock;
  #at: { time: number; received: number } | undefined;
  #bytesPerMs: number | undefined;

  constructor(clock: SessionClock) {
    this.#clock = clock;
  }

  secondsLeft(received: number, total: number): number | undefined {
    const time = this.#clock.now();
    const last = this.#at;
    if (!last || time - last.time >= tellMs) {
      this.#at = { time, received };
      if (last) {
        const now = (received - last.received) / (time - last.time);
        const share = Math.min(1, (time - last.time) / speedMs);
        this.#bytesPerMs =
          this.#bytesPerMs === undefined ? now : this.#bytesPerMs * (1 - share) + now * share;
      }
    }
    return this.#bytesPerMs ? Math.round((total - received) / this.#bytesPerMs / 1000) : undefined;
  }
}

const diskIsFull = "The disk is full.";

function wordsFor(error: unknown): string {
  if (error instanceof DeviceRefused) return error.message;
  if (error instanceof DownloadError) {
    if (error.code === "no_space") return diskIsFull;
    if (error.code === "checksum_mismatch")
      return "What came from Google was damaged. Try it again.";
    return "The connection to Google was lost. Try it again, and it goes on where it stopped.";
  }
  if (isSystemError(error) && error.code === "ENOSPC") return diskIsFull;
  return "The tools could not be unpacked. Try it again.";
}

/** Installs Google's tools into a folder of this server's own, and never into the person's SDK. */
export class AndroidSetup implements PlatformSetup {
  readonly #options: AndroidSetupOptions;
  readonly #host: Host;
  readonly #sdk: string;
  readonly #downloads: string;
  readonly #unpacking: string;
  #catalogue: { read: Promise<AndroidCatalogue>; until: number } | undefined;
  #run:
    | {
        state: DeviceSetup;
        emulator: EmulatorSettings | undefined;
        end: AbortController;
        ended: Promise<void>;
        cleanupProblem?: string;
      }
    | undefined;
  #failed: { version?: string; problem: string } | undefined;
  #changed: () => void = () => {};
  #closing = new AbortController();

  constructor(options: AndroidSetupOptions) {
    this.#options = options;
    this.#host = options.host ?? process;
    this.#sdk = ownSdk(options.folder);
    this.#downloads = join(options.folder, "downloads");
    this.#unpacking = join(options.folder, "unpacking");
  }

  /** Calls `changed` after each change to what `state` gives, until the returned function. */
  watch(changed: () => void): () => void {
    this.#changed = changed;
    return () => {
      if (this.#changed === changed) this.#changed = () => {};
    };
  }

  state(missing: readonly ToolPart[]): DeviceSetup | undefined {
    if (this.#run) return this.#run.state;
    if (this.#failed?.version) return { for: "emulators", ...this.#failed };
    if (!missing.length || !hasTools(this.#host)) return undefined;
    return { for: kindOf(missing), ...this.#failed };
  }

  /** Whether there may be versions of Android to install besides those that are here. */
  get hasMoreVersions(): boolean {
    return hasTools(this.#host);
  }

  async moreVersions(): Promise<MoreVersion[]> {
    const pending = this.#closing;
    await this.#options.missing();
    if (pending.signal.aborted) throw new DeviceRefused("Setup was cancelled.");
    const all = await this.#asked((catalogue) => catalogue.versions(this.#host));
    const here = this.#options.versions();
    return all.filter(({ version }) => !here.includes(version)).slice(0, maxEmulatorVersions);
  }

  async offer(version?: string): Promise<DeviceToolsOffer> {
    const { parts, tools } = await this.#wanted(version);
    const download = sizeOf(tools.packages);
    const isForEmulators = kindOf(parts) === "emulators";
    return {
      offer: nameOf(tools),
      download,
      disk: Math.round(download * unpackedRate) + (isForEmulators ? usedDisk : 0),
      terms: tools.terms,
    };
  }

  get busy() {
    return this.#run !== undefined;
  }

  #alreadyInstalling(emulator?: EmulatorSettings): boolean {
    const run = this.#run;
    if (!run) return false;
    if (emulator ? sameEmulatorSettings(run.emulator, emulator) : !run.emulator) return true;
    throw new DeviceRefused("Something else is being installed. Try it again after that.");
  }

  async install(offer: string, emulator?: EmulatorSettings): Promise<void> {
    if (this.#alreadyInstalling(emulator)) return;
    const request = this.#closing;
    const version = emulator?.version;
    const { parts, tools } = await this.#wanted(version);
    if (nameOf(tools) !== offer)
      throw new DeviceRefused("Google offers something else now. Look at it once more.");
    await this.#checkDisk(tools.packages, kindOf(parts) === "emulators");
    if (this.#alreadyInstalling(emulator)) return;
    if (request.signal.aborted) throw new DeviceRefused("Setup was cancelled.");
    this.#failed = undefined;
    const end = new AbortController();
    const total = sizeOf(tools.packages);
    const state: DeviceSetup = {
      for: kindOf(parts),
      ...(version && { version }),
      progress: { received: 0, total },
    };
    const run = { state, emulator, end, ended: Promise.resolve() };
    this.#run = run;
    run.ended = this.#install(tools.packages, emulator, end.signal);
    this.#changed();
  }

  async cancel(): Promise<void> {
    this.#closing.abort();
    this.#closing = new AbortController();
    this.#catalogue = undefined;
    const run = this.#run;
    if (!run) return;
    run.end.abort(new DownloadCancelled());
    await run.ended;
    if (run.cleanupProblem) throw new DeviceRefused(run.cleanupProblem);
  }

  /** Keeps what is downloaded, so that the next installation goes on there. */
  async close(): Promise<void> {
    const reason = new Error("The server stops");
    this.#closing.abort(reason);
    this.#run?.end.abort(reason);
    await this.#run?.ended;
  }

  async #wanted(version?: string): Promise<{ parts: ToolPart[]; tools: Tools }> {
    const pending = this.#closing;
    const parts = await this.#options.missing();
    if (pending.signal.aborted) throw new DeviceRefused("Setup was cancelled.");
    const isHere = version === undefined || this.#options.versions().includes(version);
    if (!isHere && !parts.includes("system")) parts.push("system");
    if (!parts.length) throw new DeviceRefused("The Android tools are there already.");
    const tools = await this.#asked((catalogue) => {
      const found = catalogue.tools(parts, this.#host, version);
      if (found.terms.length > maxToolsTerms) throw new Error("Google's terms are too long");
      return found;
    });
    return { parts, tools };
  }

  async #asked<Answer>(ask: (catalogue: AndroidCatalogue) => Answer): Promise<Answer> {
    if (!hasTools(this.#host))
      throw new DeviceRefused("Google has no Android tools for this kind of computer.");
    try {
      return ask(await this.#read());
    } catch (error) {
      this.#catalogue = undefined;
      this.#options.log(`Could not read Google's lists of tools: ${(error as Error).message}`);
      throw new DeviceRefused("Google’s list of the Android tools cannot be read now.");
    }
  }

  #read(): Promise<AndroidCatalogue> {
    const now = this.#options.clock.now();
    if (!this.#catalogue || this.#catalogue.until < now)
      this.#catalogue = {
        read: readCatalogue(this.#closing.signal, this.#options.source),
        until: now + keepCatalogueMs,
      };
    return this.#catalogue.read;
  }

  async #checkDisk(packages: readonly ToolPackage[], isForEmulators: boolean): Promise<void> {
    makePrivateFolder(this.#options.folder);
    const free = await this.#options.freeDisk(this.#options.folder);
    const files = Math.round(sizeOf(packages) * unpackedRate);
    const needed = files + (isForEmulators ? neededDisk : files);
    if (free >= needed) return;
    throw new DeviceRefused(
      `This needs ${inGigabytes(needed)} GB of free space on the disk. There are ${Math.floor(free / 1024 ** 3)} GB.`,
    );
  }

  #progress(change: Partial<NonNullable<DeviceSetup["progress"]>>): void {
    const run = this.#run;
    if (!run?.state.progress) return;
    run.state = { ...run.state, progress: { ...run.state.progress, ...change } };
    this.#changed();
  }

  async #install(
    packages: readonly ToolPackage[],
    emulator: EmulatorSettings | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const { log } = this.#options;
    const isForEmulators = this.#run?.state.for === "emulators";
    try {
      const folder = await this.#download(packages, signal);
      this.#progress({ received: sizeOf(packages), secondsLeft: undefined, isUnpacking: true });
      for (const each of packages) await this.#unpack(folder.path(each), each, signal);
      await rm(this.#downloads, { recursive: true, force: true });
      signal.throwIfAborted();
      await this.#options.installed(isForEmulators, emulator);
      log("Installed the Android tools");
    } catch (error) {
      if (signal.reason instanceof DownloadCancelled) {
        log("The installation of the Android tools was cancelled");
        await this.#clean(this.#downloads);
      } else if (!signal.aborted) {
        log(`The installation of the Android tools failed: ${(error as Error).message}`);
        this.#failed = {
          ...(emulator && { version: emulator.version }),
          problem: wordsFor(error),
        };
      }
    } finally {
      await this.#clean(this.#unpacking);
      this.#run = undefined;
      this.#changed();
    }
  }

  async #clean(folder: string) {
    try {
      await rm(folder, { recursive: true, force: true });
    } catch {
      const problem = "Could not clean up temporary Android tools.";
      if (this.#run) this.#run.cleanupProblem = problem;
      this.#failed = { problem };
      this.#options.log(problem);
    }
  }

  async #download(packages: readonly ToolPackage[], signal: AbortSignal): Promise<ModelFiles> {
    const { clock, log, source } = this.#options;
    const folder = new ModelFiles({
      dataDir: this.#options.folder,
      directory: this.#downloads,
      files: packages,
      log,
    });
    const downloader = new Downloader({ folder, clock, log, ...(source && { source }) });
    const speed = new Speed(clock);
    let toldAt = -Infinity;
    let most = 0;
    let tries = 0;
    const onProgress = (received: number, total: number) => {
      if (received > most) tries = 0;
      most = Math.max(most, received);
      const secondsLeft = speed.secondsLeft(received, total);
      if (clock.now() - toldAt < tellMs) return;
      toldAt = clock.now();
      this.#progress({ received, secondsLeft });
    };
    for (;;) {
      try {
        await downloader.download(packages, { signal, onProgress, progressSteps });
        return folder;
      } catch (error) {
        const wait = againMs[tries++];
        const isLost = error instanceof DownloadError && error.code === "download_failed";
        if (!isLost || wait === undefined || signal.aborted) throw error;
        this.#progress({ secondsLeft: undefined });
        await this.#wait(wait, signal);
      }
    }
  }

  async #wait(ms: number, signal: AbortSignal): Promise<void> {
    const { clock } = this.#options;
    await new Promise<void>((resolve) => {
      const timer = clock.setTimeout(resolve, ms);
      signal.addEventListener(
        "abort",
        () => {
          clock.clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
    signal.throwIfAborted();
  }

  async #unpack(archive: string, { folder, root }: ToolPackage, signal: AbortSignal) {
    const to = join(this.#sdk, folder);
    await rm(this.#unpacking, { recursive: true, force: true });
    await unpackZip(archive, this.#unpacking, signal);
    await rm(to, { recursive: true, force: true });
    await mkdir(dirname(to), { recursive: true });
    await rename(join(this.#unpacking, root), to);
    await rm(archive);
  }
}

const nameOf = ({ packages, terms }: Tools) =>
  createHash("sha256")
    .update(JSON.stringify([packages.map(({ sha1, bytes }) => [sha1, bytes]), terms]))
    .digest("hex")
    .slice(0, 32);
