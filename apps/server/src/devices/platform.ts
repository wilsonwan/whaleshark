import type { Readable } from "node:stream";
import type {
  Device,
  DeviceConditions,
  DeviceConditionChange,
  DeviceHelperStatus,
  DeviceInput,
  DeviceKey,
  DevicePicture,
  DevicePlace,
  DeviceSetup,
  DeviceToolsOffer,
  EmulatorProblem,
  EmulatorSettings,
  MoreVersion,
  PhonePairing,
} from "@whaleshark/protocol";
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

/** What an agent does. Each is whole, so that it leaves no finger on the screen. */
export type DeviceAction =
  | ({ type: "tap" | "hold" } & DevicePlace)
  | { type: "swipe"; from: DevicePlace; to: DevicePlace }
  /**
   * Into the field at a place, or else the one that has the focus. With `replaces` in place of what
   * is in it.
   */
  | { type: "text"; text: string; replaces: boolean; at?: DevicePlace | undefined }
  | { type: "key"; key: DeviceKey }
  | { type: "rotate" };

/** Something on the screen that a person can read or touch. */
export interface ScreenItem {
  /** Such as `button`, `field` or `text`. */
  kind: string;
  text: string;
  /** Such as `focused`, `checked` or `off`. */
  states: string[];
  from: DevicePlace;
  to: DevicePlace;
  /** The same for the same item in a later reading. Two items may have the same. */
  name: string;
}

export interface DeviceScreen {
  /** The app in front. */
  app: string;
  size: ScreenSize;
  /** A keyboard covers the end of the screen. What it covers is not among the items. */
  hasKeyboard: boolean;
  items: ScreenItem[];
}

export interface Photo extends ScreenSize {
  /** Red, green, blue and a byte to skip for each pixel, row by row. */
  pixels: Uint8Array;
}

export interface OpenTarget {
  /** The app by its name in the system. */
  app?: string | undefined;
  /** Opened in the app, when there is one. */
  link?: string | undefined;
  /** Ends the app first. */
  isFresh: boolean;
}

export interface DeviceLogWish {
  lines: number;
  /** Only this app. */
  app?: string | undefined;
  /** Only warnings and worse. */
  hasOnlyProblems: boolean;
}

/** The device did not do what was asked. The message is for the agent and holds nothing secret. */
export class DeviceRefused extends Error {}

export interface FoundEmulators {
  /** Why none can start. */
  problem?: EmulatorProblem;
  /** They run without a graphics card. */
  isSlow?: true;
  /** The versions of Android for new ones, the newest first. */
  versions?: string[];
  /** `PlatformSetup.moreVersions` says which others there are. */
  hasMoreVersions?: true;
}

/** Starts and stops the emulators of a platform. */
export interface PlatformEmulators {
  /** Starts one that is off. Resolves with its id from now on, long before it is ready. */
  start(device: string, signal?: AbortSignal): Promise<string>;
  /** Resolves once it is off, and rejects when it goes on. */
  stop(device: string): Promise<void>;
  /** The bytes of memory that one which is off needs. */
  memoryFor(device: string): number;
  /** The id that one which this server started has while it is off. */
  offIdOf(device: string): string | undefined;
  /** Whether it ended by itself, or does so within that time. False for those of others. */
  hasCrashed(device: string, withinMs: number): Promise<boolean>;
  /** Makes one, and resolves with its id. */
  create(settings: EmulatorSettings): Promise<string>;
  /** Changes one that is off and that this server made. */
  change(device: string, settings: EmulatorSettings): Promise<void>;
  /** Deletes one that is off and that this server made. */
  delete(device: string): Promise<void>;
  /** Ends those that this server started. */
  close(): Promise<void>;
}

/** What a real phone needs, on which nothing stays changed. */
export interface PlatformPhones {
  /** Whether its screen is on. */
  isOn(phone: string): Promise<boolean>;
  /** Puts off the time when it turns its screen off by itself. Leaves one that is off as it is. */
  keepOn(phone: string): Promise<void>;
  /** Undoes what the people and agents that used it changed about how it works. */
  putBack(phone: string): Promise<void>;
}

/** Adds real phones over the network. */
export interface PlatformPairing {
  /** With the phone that shows this code, at `address` or wherever it is found. */
  pair(code: string, address?: string): Promise<PhonePairing>;
  /** Connects one that is paired. */
  connect(address: string): Promise<void>;
}

/** Installs the tools that a computer lacks. Its failures are for people. */
export interface PlatformSetup {
  readonly busy: boolean;
  /** The versions for new emulators that could be installed, the newest first. */
  moreVersions(): Promise<MoreVersion[]>;
  /** For one of those versions, or for what is missing. */
  offer(version?: string): Promise<DeviceToolsOffer>;
  /** Resolves once it has begun. At its end it makes `emulator`, which has the version offered. */
  install(offer: string, emulator?: EmulatorSettings): Promise<void>;
  /** Ends an installation and removes what it left. */
  cancel(): Promise<void>;
  /** Ends an installation, which a later one takes up where it was. */
  close(): Promise<void>;
}

export type DevicesChanged = (
  tools: PlatformTools,
  /** Those that run or are connected, and the emulators that are off. */
  devices: readonly Device[],
  /** Undefined when the computer has no program that runs them, and could run them. */
  emulators?: FoundEmulators,
  setup?: DeviceSetup,
) => void;

/** One kind of system whose devices a computer can show. */
export interface DevicePlatform {
  /** Tells the devices now and after each change, until the returned function is called. */
  watch(changed: DevicesChanged): () => void;
  conditions?(
    device: string,
    change: DeviceConditionChange | undefined,
    check: () => void,
  ): Promise<DeviceConditions>;
  helpers?(): Promise<DeviceHelperStatus["tools"]>;
  watchSetup?(changed: (setup?: DeviceSetup) => void): () => void;
  emulators?: PlatformEmulators;
  phones?: PlatformPhones;
  pairing?: PlatformPairing;
  setup?: PlatformSetup;
  /** Undefined when this computer cannot get video from its devices. */
  video?(device: string, quality: VideoQuality, sink: VideoSink): Video;
  /** The screen as an image file. */
  picture(device: string): Promise<Uint8Array>;
  photo(device: string): Promise<Photo>;
  read(device: string): Promise<DeviceScreen>;
  act(device: string, action: DeviceAction): Promise<void>;
  /** Installs an app from the bytes of its file. */
  install(device: string, file: Readable, size: number, signal: AbortSignal): Promise<void>;
  open(device: string, target: OpenTarget): Promise<void>;
  /** The last lines, the newest at the end. */
  log(device: string, wish: DeviceLogWish): Promise<string>;
}
