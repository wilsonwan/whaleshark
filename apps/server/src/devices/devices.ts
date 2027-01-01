import { isDeepStrictEqual } from "node:util";
import {
  decodeDesktopInput,
  desktopVideoFeature,
  decodeDeviceAnswer,
  decodeDeviceInput,
  errorCode,
  maxConnectionDeviceViews,
  maxDevices,
  type ParsedParams,
  type Device,
  type DeviceEnding,
  type DeviceInput,
  type DeviceConditionChange,
  type DeviceHelperStatus,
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
import { Desktops, desktopId, type DesktopOptions } from "./desktops.ts";
import { findEncoder } from "./desktop-host.ts";
import { DesktopView } from "./desktop-view.ts";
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
  desktops?: DesktopOptions;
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
  mark?: string | undefined;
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
  desktop?: DesktopView;
  /** The client shows a desktop as video. */
  takesVideo?: boolean;
  leave?: () => void;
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
  readonly desktops: Desktops | undefined;
  readonly #closing = new Set<Promise<void>>();
  readonly #desktopWatchers = new Set<(list: DeviceList) => void>();
  #desktopList: DeviceList | undefined;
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
      isHeld: (device) => this.#isHeld(device),
      changed: () => this.#tell(),
    });
    if (options.desktops)
      this.desktops = new Desktops({
        ...options.desktops,
        clock: options.clock,
        uses: this.uses,
        memory: options.memory,
        log: (line) => options.log(line),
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

  #switching = false;

  get enabled() {
    return this.#options.notes.values.enabled !== false;
  }

  requireAndroid() {
    if (!this.enabled || this.#switching)
      throw new DeviceRefused(
        "Android device support is off. Turn it on in Devices on this computer.",
      );
  }

  async helperStatus(): Promise<DeviceHelperStatus> {
    const tools = (await this.#options.platform.helpers?.()) ?? [];
    return { enabled: this.enabled, tools };
  }

  async setHelpers(enabled: boolean) {
    if (this.#switching) throw new DeviceRefused("Android support is changing. Try again.");
    if (enabled && this.enabled) return this.helperStatus();
    this.#switching = true;
    try {
      if (this.enabled !== enabled) this.#options.notes.set({ enabled });
      if (!enabled) {
        this.#stopFollowing?.();
        this.#stopFollowing = undefined;
        this.#found = { tools: "failed", devices: [] };
        this.#tell();
        for (const view of this.#views) if (!desktopId(view.device)) this.#end(view, "gone");
        this.opens.stop();
        const results = await Promise.allSettled([
          this.#care?.release(),
          this.#options.platform.setup?.cancel(),
          this.starts.close(),
        ]);
        if (results.some((r) => r.status === "rejected"))
          throw new DeviceRefused(
            "Android support is off, but a helper could not stop or a phone could not be restored. Check the devices and try again.",
          );
      }
    } finally {
      this.#switching = false;
      if (this.#watchers.size || this.#desktopWatchers.size) {
        if (enabled && this.enabled) {
          this.#stopFollowing?.();
          this.#stopFollowing = undefined;
          this.#list = undefined;
          this.#desktopList = undefined;
          this.#found = undefined;
        }
        this.#watch();
      } else this.#unfollow();
    }
    return this.helperStatus();
  }

  async conditions(transfers: Transfers, transfer: number, change?: DeviceConditionChange) {
    const view = [...this.#views].find(
      (v) => v.client?.transfers === transfers && v.client.transfer === transfer,
    );
    const device = this.#list?.devices.find((d) => d.id === view?.device);
    if (!view || !device || device.platform !== "android" || !this.platform.conditions)
      throw new DeviceRefused("This Android screen is no longer available.");
    const check = () => {
      this.requireAndroid();
      const current = this.#list?.devices.find((d) => d.id === device.id);
      if (
        !this.#views.has(view) ||
        !view.video ||
        current?.state !== "ready" ||
        current.mark !== view.mark ||
        current.kind !== device.kind ||
        (change && view.line instanceof PictureLine && view.line.isPaused)
      )
        throw new DeviceRefused("This screen has changed or paused. Open it again.");
    };
    check();
    if (change) this.uses.touched(device.id);
    const result = await this.platform.conditions(device.id, change, check);
    check();
    return result;
  }

  get platform(): DevicePlatform {
    return this.#options.platform;
  }

  /**
   * Follows the devices until `stop`. `list` resolves once they are known, and `changed` gets each
   * later list.
   */
  follow(changed: (list: DeviceList) => void = () => {}, desktop = false): Following {
    const watchers = desktop ? this.#desktopWatchers : this.#watchers;
    const latest = () => (desktop ? this.#desktopList : this.#list);
    let isKnown = false;
    let known: (list: DeviceList) => void = () => {};
    const first = new Promise<DeviceList>((resolve) => (known = resolve));
    const watcher = (list: DeviceList) => (isKnown ? changed(list) : known(list));
    watchers.add(watcher);
    this.#watch();
    const current = latest();
    if (current) known(current);
    const list = first.then((value) => {
      isKnown = true;
      return latest() ?? value;
    });
    const stop = () => {
      known({ tools: "ready", devices: [] });
      if (watchers.delete(watcher) && !this.#watchers.size && !this.#desktopWatchers.size)
        this.#unfollow();
    };
    return { list, stop };
  }

  #watch() {
    if (this.#stopFollowing) return;
    if (!this.enabled) {
      const changed = (setup?: DeviceList["setup"]) => {
        this.#found = { tools: "failed", devices: [], ...(setup && { setup }) };
        this.#tell();
      };
      this.#stopFollowing = this.#options.platform.watchSetup?.(changed) ?? (() => {});
      if (!this.#found || this.#found.tools !== "failed") changed();
      return;
    }
    this.#stopFollowing = this.#options.platform.watch((tools, devices, emulators, setup) => {
      if (!this.enabled) return;
      this.#found = {
        tools,
        devices: devices.slice(0, maxDevices),
        ...(emulators && { emulators: { ...emulators, atOnce: 1, memory: 0 } }),
        ...(setup && { setup }),
      };
      this.#tell();
    });
  }

  #tell(): void {
    if (!this.#found) return;
    this.#care?.check(this.#found.devices);
    this.opens.keep(new Set(this.#found.devices.map(({ id }) => id)));
    const next = this.starts.shown({
      ...this.#found,
      ...(!this.enabled && { androidOff: true as const }),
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
    const all = this.desktops?.shown(next) ?? next;
    const changed = !isDeepStrictEqual(next, this.#list);
    if (!changed && isDeepStrictEqual(all, this.#desktopList)) return;
    this.#list = next;
    this.#desktopList = all;
    this.#endGone([...next.devices, ...all.devices.filter((d) => d.kind === "desktop")]);
    if (changed) for (const each of this.#watchers) each(next);
    for (const each of this.#desktopWatchers) each(all);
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
    return !!this.#options.platform.setup?.busy || !!this.desktops?.installing;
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
      const known = await list;
      const device = (
        desktopId(params.device) ? (this.desktops?.rows() ?? []) : known.devices
      ).find(({ id }) => id === params.device);
      if (!device) throw new MethodError(errorCode.notFound, "This device is not there any more.");
      if (device.state !== "ready")
        throw new MethodError(errorCode.failed, "This device does not show its screen yet.");
      const own = [...this.#views].filter(({ client }) => client?.transfers === call.transfers);
      if (own.length >= maxConnectionDeviceViews || this.#views.size >= maxServerViews)
        throw new MethodError(errorCode.limitReached, "Too many devices are shown already.");
      const view = this.#open(params, call, stop);
      view.mark = device.mark;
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
    this.requireAndroid();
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
    if (!this.#views.has(view)) return;
    const isSlow = (this.#slowUntil.get(view.device) ?? 0) > this.#options.clock.now();
    this.#show(view, isSlow && view.quality === "high" ? "low" : view.quality);
  }

  #open(
    { device, transfer, quality }: { device: string; transfer: number; quality: DeviceQuality },
    { transfers, sendEvent, features }: Pick<Call, "transfers" | "sendEvent" | "features">,
    unfollow: () => void,
  ): View {
    const line = new PictureLine({
      write: (data) => transfers.write(transfer, data),
      renew: (waitMs) => {
        if (view.desktop) view.desktop.renew();
        else view.video?.renew(waitMs);
      },
      slow: () => this.#showSmaller(view),
    });
    const view: View = {
      device,
      client: { transfers, transfer },
      quality: desktopId(device) || this.#options.platform.video ? quality : "still",
      below: (failed) => (failed === "still" ? undefined : "still"),
      line,
      takesVideo: features?.includes(desktopVideoFeature) ?? false,
      fingers: new Fingers(),
      unfollow,
      ended: (reason) => {
        transfers.close(transfer);
        sendEvent("devices.ended", { transfer, reason });
      },
    };
    const received = (data: Uint8Array) => {
      const answer = decodeDeviceAnswer(data);
      if (answer?.type === "confirm") {
        line.confirm(answer.received);
        view.desktop?.confirm();
      }
      if (answer?.type === "renew") line.restart();
      if (answer?.type === "shown") view.desktop?.shown(answer);
      const input = answer ? undefined : decodeDeviceInput(data);
      if (view.desktop) {
        if (answer || (!view.desktop.controls && this.#controller(device))) return;
        const action = input ?? decodeDesktopInput(data);
        if (
          !action ||
          action.type === "rotate" ||
          (action.type === "pointer" && action.buttons > 7 && !view.desktop.controls) ||
          (action.type === "key" && ["home", "back", "recents"].includes(action.key)) ||
          (action.type === "touch" && (action.finger !== 0 || !view.fingers.touch(action)))
        )
          return;
        view.desktop.act(action);
        this.uses.touched(device);
      } else if (input && !line.isPaused) this.#act(view, input);
    };
    if (!transfers.open(transfer, () => this.#remove(view), received))
      throw new MethodError(
        errorCode.invalidParams,
        `This connection already has an open transfer numbered ${transfer}.`,
      );
    this.#views.add(view);
    return view;
  }

  #isHeld(device: string, except?: View) {
    return [...this.#views].some(
      (view) =>
        view !== except && view.device === device && (view.fingers.areDown || view.desktop?.held),
    );
  }

  #controller(device: string) {
    return [...this.#views].find((view) => view.device === device && view.desktop?.controls);
  }

  async control(
    transfers: Transfers,
    params: ParsedParams<"devices.control">,
    requiresControl: boolean,
  ) {
    const { transfer, action } = params;
    const view = [...this.#views].find(
      (v) => v.client?.transfers === transfers && v.client.transfer === transfer,
    );
    if (!view?.desktop)
      throw new MethodError(errorCode.notFound, "This desktop is no longer shown.");
    if (action !== "take") {
      if (!view.desktop.controls && requiresControl)
        throw new MethodError(errorCode.failed, "Take over first.");
      if (!view.desktop.controls && this.#controller(view.device))
        throw new MethodError(errorCode.failed, "Another window controls this desktop.");
      if (params.action !== "paste") return { text: view.desktop.clipboard };
      this.uses.touched(view.device);
      if (!(await view.desktop.paste(params.text)))
        throw new MethodError(errorCode.failed, "Could not paste on the desktop.");
      return {};
    }
    if (
      (!view.desktop.controls && this.#controller(view.device)) ||
      this.#isHeld(view.device, view)
    )
      throw new MethodError(errorCode.conflict, "Another window controls this desktop.");
    const session = this.desktops?.rows().find((row) => row.id === view.device)?.session;
    if (!session) throw new MethodError(errorCode.notFound, "That desktop has stopped.");
    view.desktop.controls = true;
    this.uses.take(view.device, session);
    return {};
  }

  giveBack(transfers: Transfers, device: string) {
    const owner = this.#controller(device);
    if (owner?.desktop) {
      if (owner.client?.transfers !== transfers) return;
      if (owner.desktop.held) this.uses.releasedInput(device);
      owner.fingers.lift();
      owner.desktop.giveBack();
    }
    this.uses.giveBack(device);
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
      ...this.#closing,
      this.desktops?.close() ?? Promise.resolve(),
      this.starts.close(),
      this.#care?.stop() ?? Promise.resolve(),
      setup?.close() ?? Promise.resolve(),
    ];
    this.#watchers.clear();
    this.#desktopWatchers.clear();
    this.#unfollow();
    await Promise.all(closed);
  }

  #unfollow(): void {
    this.#stopFollowing?.();
    this.#stopFollowing = undefined;
    this.#found = undefined;
    this.#list = undefined;
    this.#desktopList = undefined;
  }

  #show(view: View, quality: DeviceQuality): void {
    if (!this.#views.has(view)) return;
    view.quality = quality;
    if (view.desktop) {
      view.desktop.lower();
      return;
    }
    if (view.video && view.line instanceof PictureLine) view.line.pause();
    this.#leave(view);
    if (desktopId(view.device) && this.desktops && view.line instanceof PictureLine) {
      const { path, leave, keepClipboard } = this.desktops.watch(view.device);
      view.leave = leave;
      const encoder = view.takesVideo && quality !== "still" ? findEncoder() : undefined;
      view.desktop = new DesktopView({ path, quality, encoder }, view.line, keepClipboard, () =>
        this.#end(view, "failed"),
      );
      return;
    }
    const key = `${quality} ${view.device}`;
    view.video = this.#videos.get(key) ?? this.#video(view.device, quality);
    this.#videos.set(key, view.video);
    view.video.add(view.line);
  }

  #act({ device, video, fingers }: View, input: DeviceInput): void {
    if (!video?.takesInput) return;
    const own = input.type === "touch" ? fingers.touch(input) : input;
    if (!own) return;
    this.uses.touched(device);
    video.act(own);
  }

  #leave(view: View): void {
    if (view.desktop) {
      if (view.desktop.held) this.uses.releasedInput(view.device);
      if (view.desktop.controls) this.uses.giveBack(view.device);
      const closed = view.desktop.stop();
      this.#closing.add(closed);
      void closed.then(() => this.#closing.delete(closed));
      view.leave?.();
      delete view.desktop;
    }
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
      interrupted: () => {
        for (const view of this.#viewsOf(video)) {
          for (const touch of view.fingers.lift()) video.act(touch);
          if (view.line instanceof PictureLine) view.line.pause();
        }
      },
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
    this.uses.keep(devices);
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
