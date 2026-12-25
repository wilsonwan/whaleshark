import { z } from "zod";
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

export const deviceSetupSchema = z.object({
  /** What the installation is for. */
  for: z.enum(deviceToolsKinds),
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
  /** Asks the maker of the tools what an installation is now. */
  "devices.toolsOffer": {
    params: z.object({}),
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
  "devices.installTools": { params: z.object({ offer: offerIdSchema }), result: z.object({}) },
  "devices.cancelTools": { params: z.object({}), result: z.object({}) },
};
export type DeviceToolsOffer = z.output<
  (typeof deviceToolsMethods)["devices.toolsOffer"]["result"]
>;
