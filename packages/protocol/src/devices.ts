import { z } from "zod";
import { buildIdSchema } from "./builds.ts";
import { deviceSetupSchema } from "./device-tools.ts";
import { entityIdSchema } from "./directory.ts";
import {
  emulatorSettingsSchema,
  maxDeviceVersionLength,
  maxEmulatorVersions,
} from "./emulators.ts";
import { maxDataBytes, maxTransfer } from "./frame.ts";
import { boundedText } from "./messages.ts";

/** The server shows devices with the `devices.*` methods. */
export const deviceTestControlsFeature = "device-test-controls";
export const deviceHelperSettingsFeature = "device-helper-settings";
export const devicesFeature = "devices";
export const desktopPasteFeature = "desktop-paste";
export const devicePauseFeature = "device-pause";
export const desktopControlFeature = "desktop-control";
/** The server sends a desktop as H.264 to a client that also announces it, and not as images. */
export const desktopVideoFeature = "desktop-video";
export const agentDesktopsFeature = "agent-desktops";
/** The server says in `Device.use` which agent acts on a device, and takes `devices.giveBack`. */
export const deviceUseFeature = "device-use";
/** The server starts and stops emulators, and says so in `DeviceList.emulators`. */
export const deviceStartFeature = "device-start";
/** The server makes emulators of its own, says so in `emulators.versions`, and changes them. */
export const deviceMakeFeature = "device-make";
/** The server lists the real phones that are connected to its computer. */
export const devicePhonesFeature = "device-phones";
/** The server pairs with a phone over Wi-Fi by the code that the phone shows. */
export const devicePairFeature = "device-pair";

/** The most devices a list holds. */
export const maxDevices = 64;
export const maxDeviceIdLength = 128;
export const maxDeviceNameLength = 100;
/** The most open views of devices that one connection holds. */
export const maxConnectionDeviceViews = 4;

export const deviceKinds = ["emulator", "phone", "desktop"] as const;
/** How a real phone is connected. */
export const deviceConnections = ["cable", "wifi"] as const;
export const devicePlatforms = ["android", "ios", "linux"] as const;
/** `unauthorized`: the person has yet to allow it on the device. */
export const deviceStates = ["off", "starting", "ready", "unauthorized", "offline"] as const;
/** `missing`: the computer has no tools for devices. */
export const deviceToolsStates = ["ready", "missing", "failed"] as const;
/**
 * `high` is at most 1280 pixels long, `low` 1024 with fewer pictures. `still` sends whole images
 * one by one, for an app that cannot decode video.
 */
export const deviceQualities = ["high", "low", "still"] as const;
/** `gone`: the device stopped or was unplugged. `failed`: its picture cannot be had. */
export const deviceEndings = ["gone", "failed"] as const;
/**
 * `kvm-missing`: the computer does not let programs run emulators at all. `kvm-closed`: Linux keeps
 * `/dev/kvm` from the user. `unsupported`: there is no emulator for this kind of computer.
 */
export const emulatorProblems = ["kvm-missing", "kvm-closed", "unsupported"] as const;
/** `paired`: it is not connected yet, and `devices.connect` needs its address. */
export const phonePairings = ["connected", "paired", "not-found"] as const;
/** What a phone shows under "Wireless debugging": an IP address, or a name for it, and a port. */
export const phoneAddress = /^(?:[\w.-]+|\[[\da-f:.]+\]):\d{1,5}$/i;
export const maxEmulatorsAtOnce = 3;

/** What an agent does with a device. */
export const deviceActs = [
  "look",
  "tap",
  "hold",
  "swipe",
  "type",
  "key",
  "turn",
  "install",
  "open",
  "log",
  "start",
  "stop",
] as const;
/** For how many seconds at the end the server counts down until the agent goes on. */
export const maxDeviceCountdown = 10;

/**
 * `starting`: the device starts, or waits until it can. `open`: the build was opened there, and no
 * other one since. `failed`: `problem` says why.
 */
export const deviceBuildStates = ["starting", "installing", "open", "failed"] as const;
export const maxBuildProblemLength = 300;

const phoneAddressSchema = z.string().max(260).regex(phoneAddress);
const deviceIdSchema = z.string().min(1).max(maxDeviceIdLength);
const transferSchema = z.int().min(1).max(maxTransfer);

export const deviceUseSchema = z.object({
  /** The session whose agent acts on the device. No other agent does so meanwhile. */
  session: entityIdSchema,
  /** What the agent does now. Absent between two actions, and for one this version does not know. */
  act: z.enum(deviceActs).optional().catch(undefined),
  /** The person uses the device, so the agent waits. */
  person: z
    .object({
      /** The seconds until the agent goes on without `devices.giveBack`, once they are few. */
      goesOnIn: z.int().min(1).max(maxDeviceCountdown).optional(),
    })
    .optional(),
});

export const deviceBuildSchema = z.object({
  /** The build of an item of the kind `build`. */
  id: buildIdSchema,
  state: z.enum(deviceBuildStates),
  /** Increases with each opening on this server and stays the same as it progresses. */
  seq: z.int().positive().optional(),
  /** For people. */
  problem: boundedText(maxBuildProblemLength).optional(),
});

export const deviceSchema = z.object({
  /** Made by the server. It names one device for as long as the device is listed. */
  id: deviceIdSchema,
  name: boundedText(maxDeviceNameLength),
  kind: z.enum(deviceKinds),
  session: entityIdSchema.optional(),
  platform: z.enum(devicePlatforms),
  /** The version of its system for people, such as `17`. Absent while it is not known. */
  version: boundedText(maxDeviceVersionLength).optional(),
  state: z.enum(deviceStates),
  connection: z.enum(deviceConnections).optional().catch(undefined),
  isTablet: z.literal(true).optional().catch(undefined),
  /**
   * Only on a phone that is `offline`. `usb-rules`: the Linux of the computer keeps it from the
   * server, as no rule for USB devices allows it.
   */
  problem: z.enum(["usb-rules"]).optional().catch(undefined),
  /**
   * The same on the device itself, until it starts again, so that an app that runs there finds it
   * and does not show it to itself: the first 32 hexadecimal digits of the SHA-256 of `whaleshark `
   * and the text of `/proc/sys/kernel/random/boot_id`, without the end of its line.
   */
  mark: z.string().max(64).optional().catch(undefined),
  /** Only on a phone whose screen is shown: it is off, and the next input turns it on. */
  isAsleep: z.literal(true).optional().catch(undefined),
  /** Only on a desktop that somebody watches: no program has a window open. */
  isEmpty: z.literal(true).optional().catch(undefined),
  use: deviceUseSchema.optional(),
  /** The stopped id of a running emulator. */
  offId: deviceIdSchema.optional(),
  /**
   * Only on an emulator that is off and starts as soon as there is room: the device that it waits
   * for to stop.
   */
  waitsFor: deviceIdSchema.optional(),
  /**
   * Only on an emulator that is off: the last time it did not `start`, or ended by itself while it
   * did `run`.
   */
  failure: z.enum(["start", "run"]).optional().catch(undefined),
  /** Only on an emulator that is off: it still shuts down, and cannot start until it has. */
  isStopping: z.literal(true).optional(),
  /** Only on an emulator that this server made, and that it therefore changes and deletes. */
  settings: emulatorSettingsSchema.optional().catch(undefined),
  /** The build that a person opened there last, with `devices.openBuild`. */
  build: deviceBuildSchema.optional().catch(undefined),
});

export const emulatorsSchema = z.object({
  /** How many may run at once. */
  atOnce: z.int().min(1).max(maxEmulatorsAtOnce),
  /** The bytes of memory of the computer. */
  memory: z.int().min(0),
  /** Why none can start. Absent when they can. */
  problem: z.enum(emulatorProblems).optional().catch(undefined),
  /** The computer has no graphics card for them, so they are slow. */
  isSlow: z.literal(true).optional(),
  /**
   * The versions of Android that the computer has for new emulators, the newest first. Absent when
   * the server makes none.
   */
  versions: z.array(boundedText(maxDeviceVersionLength)).max(maxEmulatorVersions).optional(),
  /** `devices.moreVersions` says which others the server can install. */
  hasMoreVersions: z.literal(true).optional().catch(undefined),
});

export const deviceListSchema = z.object({
  tools: z.enum(deviceToolsStates),
  androidOff: z.literal(true).optional(),
  desktopSetup: z
    .object({
      missing: z.array(boundedText(80)).max(12),
      command: boundedText(400).optional(),
      /** A desktop works without them, but its picture is no video. */
      forVideo: z.literal(true).optional().catch(undefined),
    })
    .optional(),
  /** In the order to show them. */
  devices: z.array(deviceSchema).max(maxDevices),
  /**
   * Absent when the computer has no program that runs emulators, unless `problem` says why it could
   * not run them.
   */
  emulators: emulatorsSchema.optional(),
  /** What is missing here and can be installed, or is being installed. */
  setup: deviceSetupSchema.optional().catch(undefined),
});

export type DeviceAct = (typeof deviceActs)[number];
export type DeviceUse = z.output<typeof deviceUseSchema>;
export type Device = z.output<typeof deviceSchema>;
export type PhonePairing = (typeof phonePairings)[number];
export type DeviceBuild = z.output<typeof deviceBuildSchema>;
export type EmulatorProblem = (typeof emulatorProblems)[number];
export type DeviceList = z.output<typeof deviceListSchema>;
export type DeviceQuality = (typeof deviceQualities)[number];
export type DeviceEnding = (typeof deviceEndings)[number];

const appearance = z.enum(["light", "dark", "auto"]);
const network = z.enum(["normal", "slow", "fast"]);
const coordinates = {
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
};
export const fontScales = [0.85, 1, 1.15, 1.3, 1.5, 2] as const;
export const deviceConditionChange = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("appearance"), value: appearance }),
  z.strictObject({ kind: z.literal("fontScale"), value: z.literal(fontScales) }),
  z.strictObject({ kind: z.literal("location"), ...coordinates }),
  z.strictObject({ kind: z.literal("network"), value: network }),
  z.strictObject({ kind: z.literal("folded"), value: z.boolean() }),
]);
const conditions = z.object({
  app: z.string().max(512).optional(),
  appearance: appearance.optional(),
  fontScale: z.number().positive().optional(),
  location: z.object(coordinates).optional(),
  network: network.optional(),
  folded: z.boolean().optional(),
  available: z.array(z.enum(["appearance", "fontScale", "location", "network", "folded"])).max(5),
});
const helperStatus = z.object({
  enabled: z.boolean(),
  tools: z
    .array(
      z.object({
        name: z.enum(["adb", "emulator", "video"]),
        running: z.boolean(),
        installed: z.string().max(100).optional(),
        required: z.string().max(100).optional(),
        state: z.enum(["ready", "missing", "unknown", "incompatible"]),
      }),
    )
    .max(3),
});
export type DeviceConditions = z.output<typeof conditions>;
export type DeviceConditionChange = z.output<typeof deviceConditionChange>;
export type DeviceHelperStatus = z.output<typeof helperStatus>;

export const deviceMethods = {
  "devices.conditions": {
    params: z.strictObject({ transfer: transferSchema }),
    result: conditions,
  },
  "devices.setCondition": {
    params: z.strictObject({ transfer: transferSchema, change: deviceConditionChange }),
    result: conditions,
  },
  "devices.helperStatus": { params: z.strictObject({}), result: helperStatus },
  "devices.setHelpers": { params: z.strictObject({ enabled: z.boolean() }), result: helperStatus },
  /** Lists the devices, and with `watch` starts sending each later list as `devices.changed`. */
  "devices.list": {
    params: z.object({ watch: z.boolean().optional() }),
    result: deviceListSchema,
  },
  /** Ends what `watch` began. */
  "devices.unwatch": { params: z.object({}), result: z.object({}) },
  /** Shows a device's screen in data frames of the transfer, until it ends or is detached. */
  "devices.attach": {
    params: z.object({
      device: deviceIdSchema,
      transfer: transferSchema,
      /** The best the client wants. The server goes from `high` to `low` on a slow line. */
      quality: z.enum(deviceQualities),
    }),
    result: z.object({}),
  },
  "devices.control": {
    params: z.union([
      z.object({ transfer: transferSchema, action: z.enum(["take", "copy"]) }),
      z.object({
        transfer: transferSchema,
        action: z.literal("paste"),
        text: z
          .string()
          .min(1)
          .max(maxDataBytes)
          .refine((text) => !text.includes("\0")),
      }),
    ]),
    result: z.object({ text: z.string().optional() }),
  },
  /** Lets the agent go on that waits because a person used the device. */
  "devices.giveBack": { params: z.object({ device: deviceIdSchema }), result: z.object({}) },
  /**
   * Starts an emulator that is off, or lets it wait until there is room. `device` in the result is
   * its id from now on.
   */
  "devices.start": {
    params: z.union([z.object({ device: deviceIdSchema }), z.object({ session: entityIdSchema })]),
    result: z.object({ device: deviceIdSchema }),
  },
  /** Stops an emulator, whoever started it, or ends its wait. */
  "devices.stop": { params: z.object({ device: deviceIdSchema }), result: z.object({}) },
  /** Makes an emulator, which is off. */
  "devices.create": {
    params: z.object({
      settings: emulatorSettingsSchema,
      device: deviceIdSchema.optional(),
      kind: z.enum(deviceKinds).optional(),
    }),
    result: z.object({ device: deviceIdSchema }),
  },
  /**
   * Changes an emulator of this server. One that runs stops for it and starts again. Another
   * version of Android removes what is on it.
   */
  "devices.change": {
    params: z.object({
      device: deviceIdSchema,
      settings: emulatorSettingsSchema,
      expected: emulatorSettingsSchema.optional(),
    }),
    result: z.object({ device: deviceIdSchema }),
  },
  /** Deletes an emulator of this server with all that is on it, and stops it first. */
  "devices.delete": { params: z.object({ device: deviceIdSchema }), result: z.object({}) },
  "devices.setAtOnce": {
    params: z.object({ count: z.int().min(1).max(maxEmulatorsAtOnce) }),
    result: z.object({}),
  },
  /**
   * Pairs with the phone that shows this code. Without `address` the server looks for it in the
   * network, which takes some seconds, and says `not-found` when no phone shows a code there.
   */
  "devices.pair": {
    params: z.object({
      code: z.string().regex(/^\d{6}$/),
      /** What the phone shows beside the code. */
      address: phoneAddressSchema.optional(),
    }),
    result: z.object({ state: z.enum(phonePairings) }),
  },
  /** Connects a phone that is paired. `address` is not the one that it showed beside the code. */
  "devices.connect": { params: z.object({ address: phoneAddressSchema }), result: z.object({}) },
  /**
   * Installs a build of an item and opens its app. Without `device` the server chooses one, first
   * among the emulators that run. It starts an emulator that is off. The answer comes before that is
   * done, and `Device.build` says how far it is. `device` in the result is its id from now on.
   */
  "devices.openBuild": {
    params: z.object({ build: buildIdSchema, device: deviceIdSchema.optional() }),
    result: z.object({ device: deviceIdSchema }),
  },
  "devices.detach": { params: z.object({ transfer: transferSchema }), result: z.object({}) },
};

export const deviceEvents = {
  "devices.changed": { data: deviceListSchema },
  /** The last of a transfer that the client did not detach. */
  "devices.ended": { data: z.object({ transfer: transferSchema, reason: z.enum(deviceEndings) }) },
};

/** The kinds of data frames on a device's transfer. A receiver skips any other kind. */
const kind = { size: 1, picture: 2, more: 3, pause: 4, confirm: 1, renew: 2, shown: 10 } as const;
const isFull = 1;
const isImage = 2;
const pictureHeader = 10;

/** The most bytes of a picture: a full one of a large, detailed screen as an image file. */
export const maxDevicePictureBytes = 16 * 1024 * 1024;

export interface DevicePictureHead {
  /** It can be drawn without the ones before it, and those after it need it. */
  isFull: boolean;
  /** An image file, PNG or JPEG, and not H.264. */
  isImage: boolean;
  /** Milliseconds on the server's own clock, for the distance between two pictures. */
  time: number;
}

export interface DevicePicture extends DevicePictureHead {
  bytes: Uint8Array;
}

export interface DevicePictureSize {
  width: number;
  height: number;
  /** The size of the screen itself, when its pictures are smaller. */
  screen?: { width: number; height: number };
}

export type DeviceFrame =
  | { type: "pause" }
  | ({ type: "size" } & DevicePictureSize)
  | { type: "picture"; head: DevicePictureHead; size: number; bytes: Uint8Array }
  | { type: "more"; bytes: Uint8Array };

export function encodeDevicePause(): Uint8Array {
  return Uint8Array.of(kind.pause);
}

/** The size of the pictures that follow, in pixels. */
export function encodeDeviceSize(
  width: number,
  height: number,
  screen?: DevicePictureSize["screen"],
): Uint8Array {
  const bytes = new Uint8Array(screen ? 9 : 5);
  const view = new DataView(bytes.buffer);
  bytes[0] = kind.size;
  view.setUint16(1, width);
  view.setUint16(3, height);
  if (screen) {
    view.setUint16(5, screen.width);
    view.setUint16(7, screen.height);
  }
  return bytes;
}

/** Cuts a picture into the data of its frames, each of at most `pieceBytes` of the picture. */
export function encodeDevicePicture(picture: DevicePicture, pieceBytes: number): Uint8Array[] {
  const { bytes } = picture;
  if (!bytes.length || bytes.length > maxDevicePictureBytes)
    throw new RangeError(`A picture of a device has 1 to ${maxDevicePictureBytes} bytes`);
  const pieces: Uint8Array[] = [];
  for (let from = 0; from < bytes.length; from += pieceBytes) {
    const part = bytes.subarray(from, from + pieceBytes);
    const header = from === 0 ? pictureHeader : 1;
    const piece = new Uint8Array(header + part.length);
    piece[0] = from === 0 ? kind.picture : kind.more;
    if (from === 0) {
      const view = new DataView(piece.buffer);
      piece[1] = (picture.isFull ? isFull : 0) | (picture.isImage ? isImage : 0);
      view.setUint32(2, picture.time >>> 0);
      view.setUint32(6, bytes.length);
    }
    piece.set(part, header);
    pieces.push(piece);
  }
  return pieces;
}

/** Undefined for a frame that is not whole or of a kind this version does not know. */
export function decodeDeviceFrame(data: Uint8Array): DeviceFrame | undefined {
  if (data.length > maxDataBytes) return;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data[0] === kind.pause) return { type: "pause" };
  if (data[0] === kind.size && data.length >= 5) {
    const [width, height] = [view.getUint16(1), view.getUint16(3)];
    if (!width || !height) return;
    const screen = data.length >= 9 && { width: view.getUint16(5), height: view.getUint16(7) };
    const isWhole = screen && screen.width && screen.height;
    return { type: "size", width, height, ...(isWhole && { screen }) };
  }
  if (data[0] === kind.more && data.length > 1) return { type: "more", bytes: data.subarray(1) };
  if (data[0] !== kind.picture || data.length <= pictureHeader) return;
  const size = view.getUint32(6);
  const bytes = data.subarray(pictureHeader);
  if (bytes.length > size || size > maxDevicePictureBytes) return;
  const flags = data[1]!;
  const head = {
    isFull: (flags & isFull) !== 0,
    isImage: (flags & isImage) !== 0,
    time: view.getUint32(2),
  };
  return { type: "picture", head, size, bytes };
}

/** What a client sends on the transfer. `received` counts every byte of data, modulo 2^32. */
export type DeviceAnswer =
  | { type: "confirm"; received: number }
  | { type: "renew" }
  /** How large the client shows the whole screen, in pixels of its display. */
  | { type: "shown"; width: number; height: number };

export function encodeDeviceAnswer(answer: DeviceAnswer): Uint8Array {
  if (answer.type === "renew") return Uint8Array.of(kind.renew);
  if (answer.type === "shown") {
    const bytes = new Uint8Array(5);
    const view = new DataView(bytes.buffer);
    bytes[0] = kind.shown;
    view.setUint16(1, Math.min(0xffff, Math.ceil(answer.width)));
    view.setUint16(3, Math.min(0xffff, Math.ceil(answer.height)));
    return bytes;
  }
  const bytes = new Uint8Array(5);
  bytes[0] = kind.confirm;
  new DataView(bytes.buffer).setUint32(1, answer.received >>> 0);
  return bytes;
}

export function decodeDeviceAnswer(data: Uint8Array): DeviceAnswer | undefined {
  if (data[0] === kind.renew) return { type: "renew" };
  if (data.length < 5) return;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data[0] === kind.shown) {
    const [width, height] = [view.getUint16(1), view.getUint16(3)];
    return width && height ? { type: "shown", width, height } : undefined;
  }
  if (data[0] !== kind.confirm) return;
  return { type: "confirm", received: view.getUint32(1) };
}

/**
 * Puts the pictures of a transfer together from its frames. `receive` returns what is complete with
 * this frame, and throws when a frame does not follow from the ones before it.
 */
export class DevicePictures {
  #picture: { head: DevicePictureHead; bytes: Uint8Array; filled: number } | undefined;

  readonly #paused: (() => void) | undefined;

  constructor(paused?: () => void) {
    this.#paused = paused;
  }

  receive(data: Uint8Array): DevicePicture | DevicePictureSize | undefined {
    const frame = decodeDeviceFrame(data);
    if (!frame) return;
    if (frame.type === "pause") {
      this.#paused?.();
      return;
    }
    if (frame.type === "size") {
      const { type: _, ...size } = frame;
      return size;
    }
    if (frame.type === "picture") {
      if (this.#picture) throw new Error("A picture began inside another");
      this.#picture = { head: frame.head, bytes: new Uint8Array(frame.size), filled: 0 };
    }
    const picture = this.#picture;
    if (!picture || picture.filled + frame.bytes.length > picture.bytes.length)
      throw new Error("A part of a picture came without its picture");
    picture.bytes.set(frame.bytes, picture.filled);
    picture.filled += frame.bytes.length;
    if (picture.filled < picture.bytes.length) return;
    this.#picture = undefined;
    return { ...picture.head, bytes: picture.bytes };
  }
}
