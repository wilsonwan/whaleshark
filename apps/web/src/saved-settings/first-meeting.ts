import {
  isFollowedSetting,
  maxHeardAs,
  settingStampSchema,
  splitServerSettingName,
  type FollowedSetting,
  type KeptSetting,
  type SavedSetting,
} from "@whaleshark/protocol";
import { sameValue, type Kept } from "./kept";

const storageKey = "whaleshark.settings-met";

/** A computer whose own settings were not the ones that the person's other computers share. */
export interface Met {
  computer: string;
  /** Each setting that differed, with the parts the computer had. */
  had: { setting: FollowedSetting; parts: Map<string, unknown> }[];
}

interface Stored {
  /** What the computer had, by the names of the settings that differed. */
  had: Record<string, unknown>;
  /** What the others had where the computer's own won, with the winner's stamp. */
  before: Record<string, Required<KeptSetting>>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readStored(value: unknown): Stored | undefined {
  if (!isObject(value) || !isObject(value.had) || !isObject(value.before)) return undefined;
  const before = Object.entries(value.before).flatMap(([name, kept]) => {
    const stamp = settingStampSchema.safeParse(isObject(kept) ? kept.stamp : undefined);
    return isObject(kept) && stamp.success
      ? [[name, { value: kept.value, stamp: stamp.data }]]
      : [];
  });
  return { had: value.had, before: Object.fromEntries(before) as Stored["before"] };
}

export const serverOf = (by: string) => /^server-([0-9a-f-]{36})/.exec(by)?.[1];

/** Whether every setting of a computer was made there, so that no device brought it others yet. */
export function isUnmet(settings: readonly SavedSetting[]): boolean {
  const makers = settings.flatMap(({ name, stamp }) =>
    splitServerSettingName(name) ? [serverOf(stamp.by)] : [],
  );
  return makers[0] !== undefined && makers.every((maker) => maker === makers[0]);
}

const spellings = (value: unknown): string[] =>
  isObject(value) && Array.isArray(value.heardAs)
    ? value.heardAs.filter((spelling) => typeof spelling === "string")
    : [];

/** A word of two computers with the spellings of both, or undefined when `kept` has them all. */
export function joinedWord(name: string, kept: unknown, other: unknown): unknown {
  if (splitServerSettingName(name)?.setting !== "words" || !isObject(kept)) return undefined;
  const own = spellings(kept);
  const known = new Set(own.map((spelling) => spelling.toLowerCase()));
  const added = spellings(other).filter((spelling) => !known.has(spelling.toLowerCase()));
  const heardAs = [...own, ...added].slice(0, maxHeardAs);
  return heardAs.length > own.length ? { ...kept, heardAs } : undefined;
}

/**
 * The computers whose settings differed when this app met them, until the person has heard of it.
 */
export function createMeetings(kept: Kept, storage: () => Storage) {
  const listeners = new Set<() => void>();
  let shown: { text: string | null; met: readonly Met[] } = { text: null, met: [] };

  function read(): Record<string, Stored> {
    try {
      const stored: unknown = JSON.parse(storage().getItem(storageKey) ?? "{}");
      if (!isObject(stored)) return {};
      return Object.fromEntries(
        Object.entries(stored).flatMap(([computer, value]) => {
          const met = readStored(value);
          return met ? [[computer, met]] : [];
        }),
      );
    } catch {
      return {};
    }
  }

  function save(computer: string, met: Stored | undefined) {
    const { [computer]: _before, ...others } = read();
    try {
      storage().setItem(storageKey, JSON.stringify({ ...others, ...(met && { [computer]: met }) }));
    } catch {
      return;
    } finally {
      for (const listener of listeners) listener();
    }
  }

  const forget = (computer: string) => save(computer, undefined);

  return {
    /**
     * Notes what differs between here and a computer met now, but not the names and colours of
     * agents, which no computer has for itself. Call it before the app takes any of the computer's
     * settings. `wins` says whether one of them replaces the one here.
     */
    note(
      computer: string,
      settings: readonly SavedSetting[],
      isMet: (setting: SavedSetting) => boolean,
      wins: (setting: SavedSetting) => boolean,
    ) {
      const differing = settings.filter((setting) => {
        const own = splitServerSettingName(setting.name);
        const mine = kept.get(setting.name)?.value ?? null;
        return (
          own &&
          isFollowedSetting(own.setting) &&
          own.setting !== "agentDetails" &&
          isMet(setting) &&
          mine !== null &&
          setting.value !== null &&
          !sameValue(mine, setting.value)
        );
      });
      if (!differing.length) return;
      const settingOf = (name: string) => splitServerSettingName(name)?.setting;
      const names = new Set(differing.map(({ name }) => settingOf(name)));
      save(computer, {
        had: Object.fromEntries(
          settings.flatMap(({ name, value }) =>
            names.has(settingOf(name)) && value !== null ? [[name, value]] : [],
          ),
        ),
        before: Object.fromEntries(
          differing
            .filter(wins)
            .map(({ name, stamp }) => [name, { value: kept.get(name)?.value, stamp }]),
        ),
      });
    },

    met: (): readonly Met[] => {
      let text: string | null = null;
      try {
        text = storage().getItem(storageKey);
      } catch {
        text = null;
      }
      if (text === shown.text) return shown.met;
      const met = Object.entries(read()).map(([computer, { had }]) => {
        const settings = new Map<FollowedSetting, Map<string, unknown>>();
        for (const [name, value] of Object.entries(had)) {
          const own = splitServerSettingName(name);
          if (!own || !isFollowedSetting(own.setting)) continue;
          const parts = settings.get(own.setting) ?? new Map<string, unknown>();
          settings.set(own.setting, parts.set(own.part, value));
        }
        return { computer, had: [...settings].map(([setting, parts]) => ({ setting, parts })) };
      });
      shown = { text, met };
      return met;
    },

    forget,

    /** Puts back what the other computers had, except for what was changed since. */
    undo(computer: string) {
      for (const [name, { value, stamp }] of Object.entries(read()[computer]?.before ?? {}))
        if (sameValue(kept.get(name)?.stamp, stamp)) kept.change(name, value);
      forget(computer);
    },

    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    changedElsewhere(key: string | null) {
      if (key === null || key === storageKey) for (const listener of listeners) listener();
    },
  };
}
