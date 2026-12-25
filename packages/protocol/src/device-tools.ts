import { z } from "zod";
import {
  emulatorSettingsSchema,
  maxDeviceVersionLength,
  maxEmulatorVersions,
} from "./emulators.ts";
import { boundedText } from "./messages.ts";

/** The server installs the tools for devices, and says so in `DeviceList.setup`. */
export const deviceToolsFeature = "device-tools";

/** `phones`: only what reaches real phones. `emulators`: also what emulators need. */
export const deviceToolsKinds = ["phones", "emulators"] as const;
export const maxSetupProblemLength = 300;
/** In characters, for all the licences of an installation. */
export const maxToolsTerms = 256 * 1024;

const bytesSchema = z.int().min(0);
const offerIdSchema = z.string().min(1).max(64);
const versionSchema = boundedText(maxDeviceVersionLength);

export const deviceSetupSchema = z.object({
  /** What the installation is for. */
  for: z.enum(deviceToolsKinds),
  /** The version of Android, when the installation is for one emulator with it. */
  version: versionSchema.optional().catch(undefined),
  /** Only while it is being installed. */
  progress: z
    .object({
      received: bytesSchema,
      total: bytesSchema,
      /** Until all is downloaded. Absent while it cannot be told. */
      secondsLeft: z.int().min(0).optional(),
      /** All is downloaded. */
      isUnpacking: z.literal(true).optional(),
    })
    .optional(),
  /** Why the last installation failed, for people. */
  problem: boundedText(maxSetupProblemLength).optional(),
});
export type DeviceSetup = z.output<typeof deviceSetupSchema>;

export const deviceToolsMethods = {
  /**
   * Asks the maker of the tools which versions of Android there are for new emulators besides those
   * in `emulators.versions`.
   */
  "devices.moreVersions": {
    params: z.object({}),
    result: z.object({
      /** The newest first. */
      versions: z
        .array(z.object({ version: versionSchema, /** The bytes. */ download: bytesSchema }))
        .max(maxEmulatorVersions),
    }),
  },
  /** Asks the maker of the tools what an installation is now. */
  "devices.toolsOffer": {
    params: z.object({
      /** One of `devices.moreVersions`. Without it, the offer is what `DeviceList.setup` is for. */
      version: versionSchema.optional(),
    }),
    result: z.object({
      /** Names this offer. Another size or other terms make another one. */
      offer: offerIdSchema,
      /** The bytes to download. */
      download: bytesSchema,
      /** About how many bytes it all takes on the disk, with one emulator if it is for them. */
      disk: bytesSchema,
      /** The terms of the maker, word for word. */
      terms: z.string().min(1).max(maxToolsTerms),
    }),
  },
  /**
   * Accepts the terms of an offer for the person, and installs it. The answer comes before that is
   * done, and `DeviceList.setup` says how far it is. Fails when the offer is not the same any more.
   */
  "devices.installTools": {
    params: z.object({
      offer: offerIdSchema,
      /** The emulator to make at the end, which is off. For an offer of its version. */
      emulator: emulatorSettingsSchema.optional(),
    }),
    result: z.object({}),
  },
  "devices.cancelTools": { params: z.object({}), result: z.object({}) },
};
/** The tool with which an agent asks the person to install what the computer lacks. */
export const installDeviceToolsName = "device_install_tools";

/** Two sizes in the unit of the larger one, such as `0.9 of 2.9 GB`, or one such as `10 MB`. */
export function inSize(bytes: number, of?: number): string {
  const isLarge = (of ?? bytes) >= 1e9;
  const inUnit = (size: number) => {
    const number = size / (isLarge ? 1e9 : 1e6);
    return isLarge && number < 9.95 ? number.toFixed(1) : String(Math.round(number));
  };
  return `${inUnit(bytes)}${of === undefined ? "" : ` of ${inUnit(of)}`} ${isLarge ? "GB" : "MB"}`;
}

/** Where Google shows the terms of its Android tools to everyone. */
export const androidTermsAddress = "https://developer.android.com/studio/terms";

export type MoreVersion = z.output<
  (typeof deviceToolsMethods)["devices.moreVersions"]["result"]
>["versions"][number];
export type DeviceToolsOffer = z.output<
  (typeof deviceToolsMethods)["devices.toolsOffer"]["result"]
>;
