import {
  correctedStamp,
  firstMetStamp,
  lowestStamp,
  newestSetting,
  nextStamp,
  savedSettings,
  settingStampSchema,
  splitSettingName,
  type KeptSetting,
  type SettingStamp,
} from "@whaleshark/protocol";

const prefix = "whaleshark.setting.";
// Earlier versions send unknown names under the settings prefix to every connected server.
const separate = new Set([
  "keyboard.shortcuts",
  "session.summaryLayout",
  "browser.searchEngine",
  "browser.searchUrl",
]);
const devicePrefix = "whaleshark.";
const conditionsKey = "whaleshark.keyboard.conditions";
const storageKey = (name: string) => (separate.has(name) ? devicePrefix : prefix) + name;
const settingName = (key: string) =>
  key === conditionsKey
    ? "keyboard.shortcuts"
    : key.slice(key.startsWith(prefix) ? prefix.length : devicePrefix.length);
const isKey = (key: string) =>
  key.startsWith(prefix) ||
  (key.startsWith(devicePrefix) && separate.has(key.slice(devicePrefix.length)));
const deviceKey = "whaleshark.device";

const hex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/** The value this version reads, or the value as it is for a setting it does not know. */
export function readable(name: string, value: unknown): unknown {
  const { setting } = splitSettingName(name);
  if (setting === undefined) return value;
  const { read, initial } = savedSettings[setting];
  return read(value) ?? initial;
}

/** Whether a value is what everybody begins with, so that nobody can tell if it was chosen. */
export function isDefault(name: string, value: unknown): boolean {
  const { setting } = splitSettingName(name);
  return setting !== undefined && sameValue(value, savedSettings[setting].initial);
}

const isOfDevice = (name: string) => {
  const { setting } = splitSettingName(name);
  return setting !== undefined && savedSettings[setting].belongs === "device";
};

export const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Every setting this device has, by its whole name: with the computer behind it for one that has a
 * value for each. Each lies in storage under a key of its own, with the stamp of its last change
 * unless it belongs to the device.
 */
export function createKept(storage: () => Storage, now: () => number = () => Date.now()) {
  const unsaved = new Map<string, string>();
  const listeners = new Set<(name: string) => void>();
  /** Two windows, and two devices with a copy of one storage, must never make the same stamp. */
  const windowId = hex(4);
  let device: string | undefined;

  function storedText(key: string): string | null {
    try {
      return storage().getItem(key);
    } catch {
      return null;
    }
  }

  function text(name: string): string | null {
    const key = storageKey(name);
    return unsaved.get(key) ?? storedText(key);
  }

  function newestCopy(key: string) {
    const pending = unsaved.get(key);
    if (pending === undefined) return;
    const mine = parse(pending);
    if (!mine?.stamp) return;
    const theirs = parse(storedText(key));
    if (!theirs?.stamp) return;
    const newest = newestSetting(mine, theirs, now());
    // Renaming a computer changes the value and keeps the stamp.
    return newest === "neither" && !sameValue(mine, theirs) ? "mine" : newest;
  }

  function save(key: string, next: string, keepOnFailure = true): boolean {
    try {
      storage().setItem(key, next);
      unsaved.delete(key);
      return true;
    } catch {
      if (keepOnFailure) unsaved.set(key, next);
      return false;
    }
  }

  function put(name: string, next: string): boolean {
    const saved = save(storageKey(name), next);
    announce(name);
    return saved;
  }

  function remove(name: string) {
    unsaved.delete(storageKey(name));
    try {
      storage().removeItem(storageKey(name));
    } finally {
      announce(name);
    }
  }

  function announce(name: string) {
    for (const listener of listeners) listener(name);
  }

  function deviceId(): string {
    if (device) return device;
    try {
      const stored = storage().getItem(deviceKey);
      device = stored && /^[0-9a-f]{12}$/.test(stored) ? stored : hex(6);
      storage().setItem(deviceKey, device);
    } catch {
      device ??= hex(6);
    }
    return device;
  }

  const by = () => `${deviceId()}-${windowId}`;

  const kept = {
    text,
    put,
    remove,
    now,

    conditionText: () => unsaved.get(conditionsKey) ?? storedText(conditionsKey),

    keepConditions(next: string) {
      save(conditionsKey, next);
      announce("keyboard.shortcuts");
    },

    hasUnsaved: () => unsaved.size > 0,

    retryUnsaved() {
      for (const [key, next] of unsaved) {
        const newest = newestCopy(key);
        if (newest === "theirs" || newest === "neither") {
          unsaved.delete(key);
          announce(settingName(key));
        } else save(key, next);
      }
    },

    get(name: string): KeptSetting | undefined {
      return parse(text(name));
    },

    names(): string[] {
      const names = new Set(
        [...unsaved.keys()].filter((key) => key !== conditionsKey).map(settingName),
      );
      try {
        const stored = storage();
        for (let index = 0; index < stored.length; index++) {
          const key = stored.key(index);
          if (key && isKey(key)) names.add(settingName(key));
        }
      } catch {
        return [...names];
      }
      return [...names];
    },

    write(name: string, value: unknown, stamp?: SettingStamp) {
      return put(name, JSON.stringify({ value, stamp }));
    },

    /** Keeps a change made here and now. Choosing what is chosen already is no change. */
    change(name: string, value: unknown) {
      const before = kept.get(name);
      if (!before || !sameValue(before.value, value)) kept.stamp(name, value);
    },

    tryChange(name: string, value: unknown) {
      const stamp = isOfDevice(name) ? undefined : nextStamp(kept.get(name)?.stamp, now(), by());
      if (!save(storageKey(name), JSON.stringify({ value, stamp }), false)) return false;
      announce(name);
      return true;
    },

    stamp(name: string, value: unknown) {
      const stamp = isOfDevice(name) ? undefined : nextStamp(kept.get(name)?.stamp, now(), by());
      kept.write(name, value, stamp);
    },

    /** Keeps what the app found out by itself, which loses to every change a person made since. */
    correct(name: string, value: unknown) {
      const before = kept.get(name);
      const stamp = before?.stamp && correctedStamp(before.stamp, value);
      if (stamp && !sameValue(before.value, value)) kept.write(name, value, stamp);
    },

    lowest: () => lowestStamp(by()),
    firstMet: () => firstMetStamp(by()),

    /** What this app says of itself when the person changes something in it. */
    app: deviceId,

    isOwn: (stamp: SettingStamp) => stamp.by.startsWith(deviceId() + "-"),

    /** Whether the value was chosen on this device, as far as that is known. */
    isChosenHere(name: string): boolean {
      const own = kept.get(name);
      if (!own) return false;
      return own.stamp ? kept.isOwn(own.stamp) : !isDefault(name, own.value);
    },

    /** Calls the listener with the name of each setting that changed. Returns a stop. */
    onChange(listener: (name: string) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Forgets what storage did not take. */
    reset() {
      unsaved.clear();
      device = undefined;
    },

    /** Another window changed the key, or cleared storage when it is null. */
    changedElsewhere(key: string | null) {
      if (key === null) {
        unsaved.clear();
        for (const listener of listeners) listener("");
      } else if (key === conditionsKey || isKey(key)) {
        if (newestCopy(key) === "mine") return;
        unsaved.delete(key);
        announce(settingName(key));
      }
    },
  };
  return kept;
}

export type Kept = ReturnType<typeof createKept>;

function parse(text: string | null): KeptSetting | undefined {
  try {
    const stored: unknown = JSON.parse(text ?? "null");
    if (typeof stored !== "object" || stored === null || !("value" in stored)) return undefined;
    const stamp = settingStampSchema.safeParse("stamp" in stored ? stored.stamp : undefined);
    return { value: stored.value, ...(stamp.success && { stamp: stamp.data }) };
  } catch {
    return undefined;
  }
}

/** The settings of this window. */
export const ownKept = createKept(() => localStorage);

globalThis.addEventListener?.("storage", ({ key }) => ownKept.changedElsewhere(key));
