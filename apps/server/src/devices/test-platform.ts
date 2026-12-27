import { tmpdir } from "node:os";
import type { Readable } from "node:stream";
import type { Device, DeviceInput, DeviceSetup, EmulatorSettings } from "@whaleshark/protocol";
import { DeviceNotes } from "./device-notes.ts";
import type {
  DeviceAction,
  DeviceLogWish,
  DevicePlatform,
  FoundEmulators,
  PlatformEmulators,
  PlatformPairing,
  PlatformPhones,
  PlatformSetup,
  PlatformTools,
  DeviceScreen,
  OpenTarget,
  Photo,
  ScreenItem,
  VideoQuality,
  VideoSink,
} from "./platform.ts";

export const pixel: Device = {
  id: "emulator-5554",
  name: "Pixel 9",
  kind: "emulator",
  platform: "android",
  version: "17",
  state: "ready",
};
/** One that is off. */
export const tablet: Device = {
  id: "avd:Tablet",
  name: "Tablet",
  kind: "emulator",
  platform: "android",
  version: "16",
  state: "off",
};

export const phone: Device = {
  id: "phone-1",
  name: "Pixel 6",
  kind: "phone",
  platform: "android",
  version: "17",
  state: "ready",
  connection: "cable",
};

/** Notes that are lost at the end, in a file that is never there. */
export class ForgottenNotes extends DeviceNotes {
  #values = { ...super.values };

  constructor() {
    super(tmpdir(), () => {});
  }

  override get values() {
    return this.#values;
  }

  override set(change: Partial<DeviceNotes["values"]>) {
    this.#values = { ...this.#values, ...change };
  }
}

/** What `Devices` needs of the computer, with much memory. */
export const roomy = () => ({
  notes: new ForgottenNotes(),
  memory: () => ({ total: 64 * 1024 ** 3, free: 60 * 1024 ** 3 }),
});

export const noBuilds = {
  find: () => {
    throw new Error("These tests open no build");
  },
};

/** Starts and stops the devices of a `FakePlatform`. */
export class FakeEmulators implements PlatformEmulators {
  found: FoundEmulators = {};
  readonly asked: string[] = [];
  isClosed = false;
  needs = 4 * 1024 ** 3;
  readonly #platform: FakePlatform;
  readonly #off = new Map<string, Device>();
  #port = 5560;

  constructor(platform: FakePlatform) {
    this.#platform = platform;
  }

  memoryFor(): number {
    return this.needs;
  }

  start(device: string): Promise<string> {
    this.asked.push(`start ${device}`);
    const id = `emulator-${(this.#port += 2)}`;
    this.#replace(device, (row) => {
      this.#off.set(id, row);
      return { ...row, id, offId: row.id, state: "starting" };
    });
    return Promise.resolve(id);
  }

  /** Lets one that starts be ready. */
  boot(id: string): void {
    this.#replace(id, (row) => ({ ...row, state: "ready" }));
  }

  /** Lets one be off. */
  end(id: string): void {
    this.#replace(
      id,
      (row) => this.#off.get(id) ?? { ...row, id: `avd:${row.name}`, state: "off" },
    );
  }

  readonly crashed = new Set<string>();

  hasCrashed(device: string): Promise<boolean> {
    return Promise.resolve(this.crashed.has(device));
  }

  offIdOf(device: string): string | undefined {
    return this.#off.get(device)?.id;
  }

  create(settings: EmulatorSettings): Promise<string> {
    const { devices } = this.#platform;
    const id = `avd:Whaleshark_${devices.length}`;
    const { version } = settings;
    this.#platform.devices = [...devices, { ...tablet, id, name: "Own", version, settings }];
    this.#platform.tell();
    return Promise.resolve(id);
  }

  change(device: string, settings: EmulatorSettings): Promise<void> {
    this.asked.push(`change ${device}`);
    this.#replace(device, (row) => ({ ...row, version: settings.version, settings }));
    return Promise.resolve();
  }

  delete(device: string): Promise<void> {
    this.asked.push(`delete ${device}`);
    this.#platform.devices = this.#platform.devices.filter(({ id }) => id !== device);
    this.#platform.tell();
    return Promise.resolve();
  }

  stop(device: string): Promise<void> {
    this.asked.push(`stop ${device}`);
    this.#replace(device, (row) => ({ ...row, state: "off", isStopping: true }));
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.isClosed = true;
    return Promise.resolve();
  }

  #replace(id: string, change: (row: Device) => Device): void {
    const platform = this.#platform;
    platform.devices = platform.devices.map((row) => (row.id === id ? change(row) : row));
    platform.tell();
  }
}

export class FakePhones implements PlatformPhones {
  readonly asked: string[] = [];
  areOn = true;

  isOn(): Promise<boolean> {
    return Promise.resolve(this.areOn);
  }

  keepOn(id: string): Promise<void> {
    this.asked.push(`keep on ${id}`);
    return Promise.resolve();
  }

  putBack(id: string): Promise<void> {
    this.asked.push(`put back ${id}`);
    return Promise.resolve();
  }
}

export class FakePlatform implements DevicePlatform {
  devices: Device[] = [pixel];
  watchers = 0;
  changed: Parameters<DevicePlatform["watch"]>[0] = () => {};
  emulators?: FakeEmulators;
  readonly phones = new FakePhones();
  pairing?: PlatformPairing;
  tools: PlatformTools = "ready";
  setup?: PlatformSetup;
  /** What the computer lacks, or is being installed. */
  lacking?: DeviceSetup | undefined;
  readonly videos: {
    quality: VideoQuality;
    sink: VideoSink;
    renewed: number;
    stopped: boolean;
    done: DeviceInput[];
  }[] = [];
  image: Uint8Array | undefined;

  tell(): void {
    this.changed(this.tools, this.devices, this.emulators?.found, this.lacking);
  }

  /** The computer runs emulators, and one is off beside those that run. */
  addEmulators(...running: Device[]): FakeEmulators {
    this.devices = [...running, tablet];
    return (this.emulators = new FakeEmulators(this));
  }

  watch(changed: Parameters<DevicePlatform["watch"]>[0]) {
    this.watchers++;
    this.changed = changed;
    queueMicrotask(() => changed(this.tools, this.devices, this.emulators?.found, this.lacking));
    return () => {
      this.watchers--;
    };
  }

  video(_device: string, quality: VideoQuality, sink: VideoSink) {
    const video = { quality, sink, renewed: 0, stopped: false, done: [] as DeviceInput[] };
    this.videos.push(video);
    return {
      renew: () => video.renewed++,
      stop: () => (video.stopped = true),
      act: (input: DeviceInput) => video.done.push(input),
    };
  }

  picture() {
    return this.image ? Promise.resolve(this.image) : Promise.reject(new Error("No image"));
  }

  get running() {
    return this.videos.filter(({ stopped }) => !stopped);
  }

  readonly done: { device: string; action: DeviceAction }[] = [];
  readonly opened: OpenTarget[] = [];
  readonly installed: Buffer[] = [];
  readonly wishes: DeviceLogWish[] = [];
  items: ScreenItem[] = [];
  logged = "";
  /** What an action waits for. */
  held: Promise<void> | undefined;

  photo(): Promise<Photo> {
    return Promise.resolve({ width: 32, height: 64, pixels: new Uint8Array(32 * 64 * 4) });
  }

  read(): Promise<DeviceScreen> {
    const size = { width: 1080, height: 2400 };
    return Promise.resolve({ app: "com.example.app", size, hasKeyboard: false, items: this.items });
  }

  async act(device: string, action: DeviceAction): Promise<void> {
    await this.held;
    this.done.push({ device, action });
  }

  async install(_device: string, file: Readable): Promise<void> {
    this.installed.push(Buffer.concat(await file.toArray()));
  }

  open(_device: string, target: OpenTarget): Promise<void> {
    this.opened.push(target);
    return Promise.resolve();
  }

  log(_device: string, wish: DeviceLogWish): Promise<string> {
    this.wishes.push(wish);
    return Promise.resolve(this.logged);
  }
}

/** An item in a row of its own, from the top of a screen that has ten. */
export function item(row: number, kind: string, text: string, ...states: string[]): ScreenItem {
  const from = { x: 0, y: row / 10 };
  const to = { x: 1, y: (row + 1) / 10 };
  return { kind, text, states, from, to, name: `${kind} ${text}` };
}
