import { isDeepStrictEqual } from "node:util";
import {
  decodeDeviceAnswer,
  decodeDeviceInput,
  errorCode,
  maxConnectionDeviceViews,
  maxDevices,
  type Device,
  type DeviceEnding,
  type DeviceInput,
  type DeviceList,
  type DeviceQuality,
} from "@whaleshark/protocol";
import type { Transfers } from "../connection.ts";
import { MethodError } from "../method-error.ts";
import type { Call } from "../methods.ts";
import type { SessionClock } from "../timeline.ts";
import { BuildOpens } from "./build-opens.ts";
import type { DeviceNotes } from "./device-notes.ts";
import { DeviceUses } from "./device-use.ts";
import { EmulatorStarts, type ComputerMemory } from "./emulator-starts.ts";
import { Fingers } from "./fingers.ts";
import { PictureLine } from "./picture-line.ts";
import { PhoneCare } from "./phone-care.ts";
import {
  DeviceRefused,
  type DevicePlatform,
  type PlatformPairing,
  type PlatformSetup,
} from "./platform.ts";
import { SharedVideo, type VideoWatcher } from "./shared-video.ts";
import { stillVideo } from "./stills.ts";

const maxServerViews = 16;
/** How long a device that could not encode the high quality in time is shown in the low one. */
const slowForMs = 5 * 60_000;

export interface DevicesOptions {
  platform: DevicePlatform;
  clock: SessionClock;
  log(line: string): void;
  /** Whether a turn of the session runs. */
  isWorking: (session: string) => boolean;
  notes: DeviceNotes;
  memory: () => ComputerMemory;
}

interface View {
  device: string;
  /** Where it goes. Undefined for a film. */
  client?: { transfers: Transfers; transfer: number };
  line: VideoWatcher;
  fingers: Fingers;
  quality: DeviceQuality;
  /** What is shown when that quality fails. */
  below(quality: DeviceQuality): DeviceQuality | undefined;
  unfollow(): void;
  /** Called after it was removed. */
  ended(reason: DeviceEnding): void;
  video?: SharedVideo;
}

/** Gets the video of a device in the server itself, and never single images. */
export interface FilmSink extends Pick<VideoWatcher, "size" | "picture"> {
  /** The last call, and not after the film was stopped. */
  ended(reason: DeviceEnding): void;
}

interface Following {
  list: Promise<DeviceList>;
  stop: () => void;
}

/** Shows the devices of this computer to the connections that watch them, and only while they do. */
export class Devices {
  readonly #options: DevicesOptions;
  readonly #watchers = new Set<(list: DeviceList) => void>();
  readonly #views = new Set<View>();
  readonly #videos = new Map<string, SharedVideo>();
  readonly #slowUntil = new Map<string, number>();
  readonly uses: DeviceUses;
  readonly starts: EmulatorStarts;
  readonly opens: BuildOpens;
  /** Undefined for a platform without real phones. */
  readonly #care: PhoneCare | undefined;
  #found: DeviceList | undefined;
  #list: DeviceList | undefined;
  #stopFollowing: (() => void) | undefined;

  constructor(options: DevicesOptions) {
    this.#options = options;
    this.uses = new DeviceUses({
      clock: options.clock,
      isWorking: options.isWorking,
      isHeld: (device) =>
        [...this.#views].some((view) => view.device === device && view.fingers.areDown),
      changed: () => this.#tell(),
    });
    const isViewed = (device: string) => [...this.#views].some((view) => view.device === device);
    const isUsedByAgent = (device: string) => this.uses.of(device) !== undefined;
    this.starts = new EmulatorStarts({
      ...options,
      emulators: options.platform.emulators,
      follow: (changed) => this.follow(changed),
      isUsed: (device) => isUsedByAgent(device) || isViewed(device),
      changed: () => this.#tell(),
    });
    this.opens = new BuildOpens({
      ...options,
      uses: this.uses,
      starts: this.starts,
      follow: (changed) => this.follow(changed),
      changed: () => this.#tell(),
    });
    const { phones } = options.platform;
    this.#care =
      phones &&
      new PhoneCare({
        clock: options.clock,
        phones,
        isViewed,
        isUsedByAgent,
        changed: () => this.#tell(),
      });
  }

  get platform(): DevicePlatform {
    return this.#options.platform;
  }

  /**
   * Follows the devices until `stop`. `list` resolves once they are known, and `changed` gets each
   * later list.
   */
  follow(changed: (list: DeviceList) => void = () => {}): Following {
    let isKnown = false;
    let known: (list: DeviceList) => void = () => {};
    const first = new Promise<DeviceList>((resolve) => (known = resolve));
    const watcher = (list: DeviceList) => (isKnown ? changed(list) : known(list));
    this.#watchers.add(watcher);
    this.#stopFollowing ??= this.#options.platform.watch((tools, devices, emulators, setup) => {
      this.#found = {
        tools,
        devices: devices.slice(0, maxDevices),
        ...(emulators && { emulators: { ...emulators, atOnce: 1, memory: 0 } }),
        ...(setup && { setup }),
      };
      this.#tell();
    });
    if (this.#list) known(this.#list);
    const list = first.then((value) => {
      isKnown = true;
      return this.#list ?? value;
    });
    const stop = () => {
      known({ tools: "ready", devices: [] });
      if (this.#watchers.delete(watcher) && this.#watchers.size === 0) this.#unfollow();
    };
    return { list, stop };
  }

  #tell(): void {
    if (!this.#found) return;
    this.#care?.check(this.#found.devices);
    this.opens.keep(new Set(this.#found.devices.map(({ id }) => id)));
    const next = this.starts.shown({
      ...this.#found,
      devices: this.#found.devices.map((device) => {
        const use = this.uses.of(device.id);
        const isAsleep = this.#care?.isAsleep(device.id);
        const build = this.opens.of(device.id);
        return {
          ...device,
          ...(use && { use }),
          ...(isAsleep && { isAsleep }),
          ...(build && { build }),
        };
      }),
    });
    if (isDeepStrictEqual(next, this.#list)) return;
    this.#list = next;
    this.#endGone(next.devices);
    for (const each of this.#watchers) each(next);
  }

  async list(): Promise<DeviceList> {
    const { list, stop } = this.follow();
    const known = await list;
    stop();
    return known;
  }

  /** Does it while the devices are followed, as only then their tools answer. */
  async pairing<T>(work: (phones: PlatformPairing) => Promise<T>): Promise<T> {
    const { pairing } = this.#options.platform;
    const { list, stop } = this.follow();
    try {
      if (!pairing || (await list).tools !== "ready")
        throw new DeviceRefused("The Android tools of this computer do not answer.");
      return await work(pairing);
    } finally {
      stop();
    }
  }

  get busy() {
    return this.#options.platform.setup?.busy ?? false;
  }

  get setup(): PlatformSetup {
    const { setup } = this.#options.platform;
    if (!setup) throw new DeviceRefused("This computer installs no tools for devices.");
    return setup;
  }

  async attach(
    params: { device: string; transfer: number; quality: DeviceQuality },
    call: Pick<Call, "transfers" | "sendEvent" | "afterReply">,
  ): Promise<void> {
    const { list, stop } = this.follow();
    try {
      const device = (await list).devices.find(({ id }) => id === params.device);
      if (!device) throw new MethodError(errorCode.notFound, "This device is not there any more.");
      if (device.state !== "ready")
        throw new MethodError(errorCode.failed, "This device does not show its screen yet.");
      const own = [...this.#views].filter(({ client }) => client?.transfers === call.transfers);
      if (own.length >= maxConnectionDeviceViews || this.#views.size >= maxServerViews)
        throw new MethodError(errorCode.limitReached, "Too many devices are shown already.");
      const view = this.#open(params, call, stop);
      this.#tell();
      call.afterReply(() => this.#begin(view));
    } catch (error) {
      stop();
      throw error;
    }
  }

  /**
   * Films a device that is followed and ready, until the returned function is called. The device
   * counts as looked at meanwhile.
   */
  film(device: string, sink: FilmSink): () => void {
    if (!this.#options.platform.video)
      throw new DeviceRefused("This computer gets no video from its devices.");
    if (this.#views.size >= maxServerViews)
      throw new DeviceRefused("Too many devices are shown already. Try again later.");
    const { stop: unfollow } = this.follow();
    const view: View = {
      device,
      quality: "high",
      below: (quality) => (quality === "high" ? "low" : undefined),
      line: {
        size: (size) => sink.size(size),
        picture: (picture) => sink.picture(picture),
        restart: () => view.video?.renew(),
      },
      fingers: new Fingers(),
      unfollow,
      ended: (reason) => sink.ended(reason),
    };
    this.#views.add(view);
    this.#tell();
    this.#begin(view);
    return () => this.#remove(view);
  }

  #begin(view: View): void {
    const isSlow = (this.#slowUntil.get(view.device) ?? 0) > this.#options.clock.now();
    this.#show(view, isSlow && view.quality === "high" ? "low" : view.quality);
  }

  #open(
    { device, transfer, quality }: { device: string; transfer: number; quality: DeviceQuality },
    { transfers, sendEvent }: Pick<Call, "transfers" | "sendEvent">,
    unfollow: () => void,
  ): View {
    const line = new PictureLine({
      write: (data) => transfers.write(transfer, data),
      renew: (waitMs) => view.video?.renew(waitMs),
      slow: () => this.#showSmaller(view),
    });
    const view: View = {
      device,
      client: { transfers, transfer },
      quality: this.#options.platform.video ? quality : "still",
      below: (failed) => (failed === "still" ? undefined : "still"),
      line,
      fingers: new Fingers(),
      unfollow,
      ended: (reason) => {
        transfers.close(transfer);
        sendEvent("devices.ended", { transfer, reason });
      },
    };
    const received = (data: Uint8Array) => {
      const answer = decodeDeviceAnswer(data);
      if (answer?.type === "confirm") line.confirm(answer.received);
      if (answer?.type === "renew") line.restart();
      const input = answer ? undefined : decodeDeviceInput(data);
      if (input) this.#act(view, input);
    };
    if (!transfers.open(transfer, () => this.#remove(view), received))
      throw new MethodError(
        errorCode.invalidParams,
        `This connection already has an open transfer numbered ${transfer}.`,
      );
    this.#views.add(view);
    return view;
  }

  detach(transfers: Transfers, transfer: number): void {
    for (const view of this.#views) {
      if (view.client?.transfers !== transfers || view.client.transfer !== transfer) continue;
      this.#remove(view);
      transfers.close(transfer);
    }
  }

  /** Resolves once the emulators that this server started have ended. */
  async stop(): Promise<void> {
    for (const view of this.#views) this.#remove(view);
    this.uses.stop();
    this.opens.stop();
    const { setup } = this.#options.platform;
    const closed = [
      this.starts.close(),
      this.#care?.stop() ?? Promise.resolve(),
      setup?.close() ?? Promise.resolve(),
    ];
    this.#watchers.clear();
    this.#unfollow();
    await Promise.all(closed);
  }

  #unfollow(): void {
    this.#stopFollowing?.();
    this.#stopFollowing = undefined;
    this.#found = undefined;
    this.#list = undefined;
  }

  #show(view: View, quality: DeviceQuality): void {
    if (!this.#views.has(view)) return;
    this.#leave(view);
    view.quality = quality;
    const key = `${quality} ${view.device}`;
    view.video = this.#videos.get(key) ?? this.#video(view.device, quality);
    this.#videos.set(key, view.video);
    view.video.add(view.line);
  }

  #act({ device, video, fingers, quality }: View, input: DeviceInput): void {
    if (quality === "still") return;
    const own = input.type === "touch" ? fingers.touch(input) : input;
    if (!own) return;
    this.uses.touched(device);
    video?.act(own);
  }

  #leave(view: View): void {
    const { video, fingers } = view;
    if (!video) return;
    for (const touch of fingers.lift()) video.act(touch);
    video.delete(view.line);
    if (video.isWatched) return;
    for (const [key, each] of this.#videos) if (each === video) this.#videos.delete(key);
  }

  #video(device: string, quality: DeviceQuality): SharedVideo {
    const { platform, clock } = this.#options;
    const video = new SharedVideo({
      clock,
      start: (sink) =>
        quality === "still" || !platform.video
          ? stillVideo(platform, device, sink, clock)
          : platform.video(device, quality, sink),
      failed: (problem) => {
        this.#options.log(`The ${quality} picture of a device failed: ${problem}`);
        for (const view of this.#viewsOf(video)) {
          const next = view.below(quality);
          if (next) this.#show(view, next);
          else this.#end(view, "failed");
        }
      },
      lagging: () => {
        this.#slowUntil.set(device, clock.now() + slowForMs);
        for (const view of this.#viewsOf(video)) this.#showSmaller(view);
      },
    });
    return video;
  }

  #viewsOf(video: SharedVideo): View[] {
    return [...this.#views].filter((view) => view.video === video);
  }

  /** Later, as both reasons are found while a picture is on its way to all views of its video. */
  #showSmaller(view: View): void {
    queueMicrotask(() => {
      if (view.quality === "high") this.#show(view, "low");
    });
  }

  #endGone(devices: readonly Device[]): void {
    this.uses.keep(new Set(devices.map(({ id }) => id)));
    for (const id of this.#slowUntil.keys())
      if (!devices.some((device) => device.id === id)) this.#slowUntil.delete(id);
    for (const view of this.#views)
      if (!devices.some(({ id, state }) => id === view.device && state === "ready"))
        this.#end(view, "gone");
  }

  #end(view: View, reason: DeviceEnding): void {
    this.#remove(view);
    view.ended(reason);
  }

  #remove(view: View): void {
    if (!this.#views.delete(view)) return;
    this.#leave(view);
    view.unfollow();
    this.starts.check();
  }
}
