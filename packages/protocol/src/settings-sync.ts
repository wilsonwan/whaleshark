import { z } from "zod";
import { safeCount } from "./messages.ts";
import { savedSettings, type SavedSettingName } from "./saved-settings.ts";

export const sessionPinOrderFeature = "session-pin-order";
export const savedSettingsFeature = "saved-settings";

/**
 * When a setting was changed, in an order that every device and server agrees on: by `at`, then
 * `count`, then `by`.
 */
export const settingStampSchema = z.object({
  /** In milliseconds since 1970, by the clock of the device or a clock it saw that was ahead. */
  at: safeCount(),
  /** Orders the changes made at one `at`. */
  count: safeCount(),
  /** The device that made the change, and its window. No two windows share one. */
  by: z.string().regex(/^[0-9a-z-]{1,64}$/),
});
export type SettingStamp = z.output<typeof settingStampSchema>;

/** The app of a person on one device. The stamps of the settings that it changes begin with it. */
export const appIdSchema = z.string().regex(/^[0-9a-f]{12}$/);

/** The app that made a change, or undefined when a server made it. */
export const appOfStamp = ({ by }: Pick<SettingStamp, "by">): string | undefined =>
  appIdSchema.safeParse(by.split("-", 1)[0]).data;

/**
 * The furthest a stamp may be ahead of the clock that reads it. It is longer than the 14 hours that
 * a clock set to the wrong time zone can be off.
 */
export const maxStampAheadMs = 24 * 60 * 60 * 1000;

/** Negative when `a` is the older, and 0 for the same change. */
export function compareStamps(a: SettingStamp, b: SettingStamp): number {
  if (a.at !== b.at) return a.at - b.at;
  if (a.count !== b.count) return a.count - b.count;
  return a.by === b.by ? 0 : a.by < b.by ? -1 : 1;
}

/** Such a stamp counts as none, so that a wrong clock cannot win for longer than that. */
export const isTooFarAhead = (stamp: SettingStamp, now: number) => stamp.at > now + maxStampAheadMs;

/** The stamp of a change made now to a setting that has the stamp `before`: always a newer one. */
export function nextStamp(before: SettingStamp | undefined, now: number, by: string): SettingStamp {
  if (!before || before.at < now || isTooFarAhead(before, now)) return { at: now, count: 0, by };
  return before.count < Number.MAX_SAFE_INTEGER
    ? { at: before.at, count: before.count + 1, by }
    : { at: before.at + 1, count: 0, by };
}

/**
 * The stamp for a value that an app corrects by itself. It is newer than `before` and older than
 * every later change, also one made at the same time. Undefined when `before` was corrected so often
 * that it has no room for more. The same correction has the same stamp on every device.
 */
export function correctedStamp(before: SettingStamp, value: unknown): SettingStamp | undefined {
  const text = JSON.stringify(value);
  let hash = 0;
  for (let index = 0; index < text.length; index++)
    hash = (Math.imul(31, hash) + text.charCodeAt(index)) | 0;
  const by = `${before.by}-${(hash >>> 0).toString(16).padStart(8, "0")}`;
  return settingStampSchema.shape.by.safeParse(by).success ? { ...before, by } : undefined;
}

/** The stamp of a value kept before there were stamps. Every change since is newer. */
export const lowestStamp = (by: string): SettingStamp => ({ at: 0, count: 0, by });

/** Whether a value is as a server or device kept it before there were stamps, and never exchanged. */
export const isLowest = (stamp: SettingStamp) => stamp.at === 0 && stamp.count === 0;

/** Whether a value is from before there were stamps, so that nobody knows when it was chosen. */
export const isUndated = (stamp: SettingStamp | undefined) => stamp?.at === 0;

/**
 * The stamp for such a value of a computer when nothing else is known. It is newer than that of
 * any computer met later, so the one met first wins.
 */
export const firstMetStamp = (by: string): SettingStamp => ({ at: 0, count: 1, by });

/** What a device or a server has for one setting. */
export interface KeptSetting {
  value: unknown;
  /** Absent for a value kept before there were stamps. */
  stamp?: SettingStamp | undefined;
}

export type NewestSetting = "mine" | "theirs" | "neither";

/** Whose copy of a setting is the newest at the time `now`, by the clock of the one who asks. */
export function newestSetting(
  mine: KeptSetting | undefined,
  theirs: KeptSetting | undefined,
  now: number,
): NewestSetting {
  const usable = (kept: KeptSetting | undefined) =>
    kept?.stamp && !isTooFarAhead(kept.stamp, now) ? kept.stamp : undefined;
  const own = usable(mine);
  const other = usable(theirs);
  if (own && other) {
    const order = compareStamps(own, other);
    return order === 0 ? "neither" : order > 0 ? "mine" : "theirs";
  }
  if (other) return "theirs";
  return mine ? "mine" : "neither";
}

/** The app's own id of a connection, which means nothing on another device. */
const isConnectionId = (value: unknown) =>
  typeof value === "string" && /^(?:local|[0-9a-f]{12})$/.test(value);

/** The setting a name is of, and the computer when it has a value for each. */
export function splitSettingName(name: string): {
  setting: SavedSettingName | undefined;
  computer: string | undefined;
} {
  const slash = name.indexOf("/");
  const base = slash < 0 ? name : name.slice(0, slash);
  return {
    setting: Object.hasOwn(savedSettings, base) ? (base as SavedSettingName) : undefined,
    computer: slash < 0 ? undefined : name.slice(slash + 1),
  };
}

/**
 * Whether a value is one for all devices. False for a setting of the device, and for one that names
 * a computer by an id that only this device knows. A setting this version does not know is.
 */
export function isForEveryDevice(name: string, value: unknown): boolean {
  const { setting, computer } = splitSettingName(name);
  if (setting === undefined) return true;
  const { belongs, perComputer, kind } = savedSettings[setting];
  if (belongs === "device" || perComputer !== (computer !== undefined)) return false;
  return !isConnectionId(computer) && !(kind === "computer" && isConnectionId(value));
}

/** The most settings a server keeps. */
export const maxSavedSettings = 4000;
/** The longest name of one, in UTF-8 bytes. */
export const maxSavedSettingNameBytes = 256;
/** The most a value takes, as JSON in UTF-8. */
export const maxSavedSettingValueBytes = 32 * 1024;
/** The most all names and values take together. */
export const maxSavedSettingsBytes = 1024 * 1024;
/** The most settings in one `savedSettings.put`. */
export const maxSavedSettingsPut = 500;

const savedSettingSchema = z.object({
  /** A name of `savedSettings`, with `/` and a computer behind it for one with `perComputer`. */
  name: z.string(),
  /** Any JSON value, also one that no version here knows. */
  value: z.custom<unknown>((value) => value !== undefined, "expected a value"),
  stamp: settingStampSchema,
});
export type SavedSetting = z.output<typeof savedSettingSchema>;

/** Why a server did not keep a setting. The set is open. */
export const savedSettingRefusals = {
  /** The server has a newer change. */
  older: "older",
  /** The stamp is too far ahead of the server's clock. */
  ahead: "ahead",
  /** The name or the value is too long. */
  tooLarge: "too_large",
  /** The server has no room for more. */
  full: "full",
} as const;

/** A server answers these when it announces the `saved-settings` feature. */
export const savedSettingsMethods = {
  /** Gives every setting the server keeps, and starts sending each later change as an event. */
  "savedSettings.subscribe": {
    params: z.object({}),
    result: z.object({ settings: z.array(savedSettingSchema) }),
  },
  /** Offers settings. Each is kept or refused by itself. */
  "savedSettings.put": {
    params: z.object({ settings: z.array(savedSettingSchema).max(maxSavedSettingsPut) }),
    result: z.object({ refused: z.array(z.object({ name: z.string(), reason: z.string() })) }),
  },
};

export const savedSettingsEvents = {
  /** Settings another app changed, sent to a connection that subscribed to them. */
  "savedSettings.changed": { data: z.object({ settings: z.array(savedSettingSchema) }) },
};
