import { z } from "zod";
import { boundedText } from "./messages.ts";

export const maxDeviceVersionLength = 32;
export const emulatorSizes = ["small", "phone", "foldable", "tablet"] as const;
/** In gigabytes. */
export const emulatorMemories = [2, 4, 6] as const;
/** The most versions of Android to choose from. */
export const maxEmulatorVersions = 16;

export const emulatorSettingsSchema = z.object({
  size: z.enum(emulatorSizes),
  /** Of Android, such as `17`. One of `emulators.versions`. */
  version: boundedText(maxDeviceVersionLength),
  /** The gigabytes of memory of the device. Without it, what fits the computer. */
  memory: z.literal(emulatorMemories).optional(),
});

export type EmulatorSize = (typeof emulatorSizes)[number];
export type EmulatorSettings = z.output<typeof emulatorSettingsSchema>;

export function sameEmulatorSettings(
  a: EmulatorSettings | undefined,
  b: EmulatorSettings,
): boolean {
  return a?.size === b.size && a.version === b.version && a.memory === b.memory;
}
