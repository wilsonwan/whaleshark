import {
  firstMetStamp,
  lowestStamp,
  nextStamp,
  savedSettings,
  settingStampSchema,
  splitSettingName,
  type KeptSetting,
  type SettingStamp,
} from "@whaleshark/protocol";

const prefix = "whaleshark.setting.";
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
  /** What storage did not take, by key. It holds until the window closes. */
  const unsaved = new Map<string, string>();
  const listeners = new Set<(name: string) => void>();
  /** Two windows, and two devices with a copy of one storage, must never make the same stamp. */
  const windowId = hex(4);
  let device: string | undefined;

  function text(name: string): string | null {
    const held = unsaved.get(prefix + name);
    if (held !== undefined) return held;
    try {
      return storage().getItem(prefix + name);
    } catch {
      return null;
    }
  }

  function put(name: string, next: string): boolean {
    let saved = true;
    try {
      storage().setItem(prefix + name, next);
      unsaved.delete(prefix + name);
    } catch {
      unsaved.set(prefix + name, next);
      saved = false;
    }
    announce(name);
    return saved;
  }

  function remove(name: string) {
    unsaved.delete(prefix + name);
    try {
      storage().removeItem(prefix + name);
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

    get(name: string): KeptSetting | undefined {
      return parse(text(name));
    },

    names(): string[] {
      const names = new Set([...unsaved.keys()].map((key) => key.slice(prefix.length)));
      try {
        const stored = storage();
        for (let index = 0; index < stored.length; index++) {
          const key = stored.key(index);
          if (key?.startsWith(prefix)) names.add(key.slice(prefix.length));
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

    stamp(name: string, value: unknown) {
      const stamp = isOfDevice(name) ? undefined : nextStamp(kept.get(name)?.stamp, now(), by());
      kept.write(name, value, stamp);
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
      } else if (key.startsWith(prefix)) {
        unsaved.delete(key);
        announce(key.slice(prefix.length));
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
