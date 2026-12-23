import { settingStampSchema, type KeptSetting, type SettingStamp } from "@whaleshark/protocol";
import { readable, sameValue, type Kept } from "./kept";

const storageKey = "whaleshark.settings-joined";
const told = "told";

interface Change {
  name: string;
  /** What was stored before, or null for nothing. */
  before: string | null;
  stamp: SettingStamp;
}

function changeOf(stored: unknown): Change[] {
  if (typeof stored !== "object" || stored === null) return [];
  const { name, before, stamp } = stored as Record<string, unknown>;
  const read = settingStampSchema.safeParse(stamp);
  return typeof name === "string" && (typeof before === "string" || before === null) && read.success
    ? [{ name, before, stamp: read.data }]
    : [];
}

/**
 * What this device had before it took settings from a computer for the first time. The person hears
 * of it once, and only when something chosen on this device changed.
 */
export function createJoined(kept: Kept, storage: () => Storage, switchOff: () => void) {
  const listeners = new Set<() => void>();
  const taken = new Map<string, { before: string | null; stamp: SettingStamp }>();
  let choiceChanged = false;

  function read(): string | null {
    try {
      return storage().getItem(storageKey);
    } catch {
      return told;
    }
  }

  function save(text: string) {
    try {
      storage().setItem(storageKey, text);
    } catch {
      return;
    } finally {
      for (const listener of listeners) listener();
    }
  }

  function changes(): Change[] {
    const text = read();
    if (text === null || text === told) return [];
    try {
      const stored: unknown = JSON.parse(text);
      return Array.isArray(stored) ? stored.flatMap(changeOf) : [];
    } catch {
      return [];
    }
  }

  return {
    /** Call it before the device takes the setting. */
    takes(name: string, theirs: KeptSetting & { stamp: SettingStamp }) {
      if (read() === told) return;
      const mine = kept.get(name);
      if (
        kept.isChosenHere(name) &&
        !sameValue(readable(name, mine?.value), readable(name, theirs.value))
      )
        choiceChanged = true;
      const earlier = taken.get(name);
      const before =
        earlier && sameValue(earlier.stamp, mine?.stamp) ? earlier.before : kept.text(name);
      taken.set(name, { before, stamp: theirs.stamp });
    },

    /** Call it when the device took everything that one computer had. */
    finish() {
      if (!choiceChanged || read() === told) return;
      const now = [...taken].map(([name, change]) => ({ name, ...change }));
      const earlier = changes().filter(({ name }) => !taken.has(name));
      save(JSON.stringify([...earlier, ...now]));
    },

    isToTell: () => changes().length > 0,

    dismiss: () => save(told),

    /** Puts back what the device had, except for what was changed since, and stops sharing. */
    undo: () => {
      switchOff();
      for (const { name, before, stamp } of changes()) {
        if (!sameValue(kept.get(name)?.stamp, stamp)) continue;
        if (before === null) kept.remove(name);
        else kept.put(name, before);
      }
      save(told);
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

    reset() {
      taken.clear();
      choiceChanged = false;
    },
  };
}
