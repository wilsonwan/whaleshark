import type { Device, DeviceInput, DevicePicture } from "@whaleshark/protocol";
import type { ScreenSize } from "./scrcpy-stream.ts";

export type VideoQuality = "high" | "low";

export interface VideoSink {
  size(size: ScreenSize): void;
  picture(picture: DevicePicture): void;
  /** The last call, and not after `stop`. */
  ended(problem: string): void;
}

export interface Video {
  /** Asks for a new full picture. */
  renew(): void;
  /** Does it on the device. Absent when the video takes no input. */
  act?(input: DeviceInput): void;
  stop(): void;
}

export type PlatformTools = "ready" | "missing" | "failed";

/** One kind of system whose devices a computer can show. */
export interface DevicePlatform {
  /** Tells the devices now and after each change, until the returned function is called. */
  watch(changed: (tools: PlatformTools, devices: readonly Device[]) => void): () => void;
  /** Undefined when this computer cannot get video from its devices. */
  video?(device: string, quality: VideoQuality, sink: VideoSink): Video;
  /** The screen as an image file. */
  picture(device: string): Promise<Uint8Array>;
}
