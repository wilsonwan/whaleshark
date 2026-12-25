import type { Readable } from "node:stream";
import type { Device, DeviceInput } from "@whaleshark/protocol";
import type {
  DeviceAction,
  DeviceLogWish,
  DevicePlatform,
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
export class FakePlatform implements DevicePlatform {
  devices: Device[] = [pixel];
  watchers = 0;
  changed: Parameters<DevicePlatform["watch"]>[0] = () => {};
  readonly videos: {
    quality: VideoQuality;
    sink: VideoSink;
    renewed: number;
    stopped: boolean;
    done: DeviceInput[];
  }[] = [];
  image: Uint8Array | undefined;

  watch(changed: Parameters<DevicePlatform["watch"]>[0]) {
    this.watchers++;
    this.changed = changed;
    queueMicrotask(() => changed("ready", this.devices));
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
