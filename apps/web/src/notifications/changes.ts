import { deviceChange, type Notification } from "@whaleshark/protocol";
import { ownKept } from "../saved-settings";

const storageKey = "whaleshark.changes-told";
const maxTold = 200;
/** Several computers tell of one change within this long of each other. */
export const gatherMs = 3000;

type Show = (machine: string, item: Notification, names: readonly string[]) => void;

function readTold(): string[] {
  try {
    const told: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(told) ? told.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Makes one notice of what several computers tell of the same change, and none of what the person
 * did in this app or of this device itself. A change is told once, also after the app starts again.
 */
export function gatherChanges(show: Show) {
  const waiting = new Map<
    string,
    { item: Notification; machines: Map<string, string>; timer: ReturnType<typeof setTimeout> }
  >();
  const told = new Set(readTold());
  let own: string | undefined;

  function note(id: string) {
    told.add(id);
    for (const oldest of told) {
      if (told.size <= maxTold) break;
      told.delete(oldest);
    }
    try {
      localStorage.setItem(storageKey, JSON.stringify([...told]));
    } catch {
      return;
    }
  }

  function tell(change: string) {
    const entry = waiting.get(change);
    if (!entry) return;
    waiting.delete(change);
    const [machine] = entry.machines.keys();
    show(machine!, entry.item, [...entry.machines.values()]);
  }

  return {
    /** The public key with which this device asks to be let in. */
    ownKey(key: string) {
      own = deviceChange(key);
    },
    heard(machine: string, name: string, item: Notification) {
      const { id, by, change } = item;
      if (change === undefined || told.has(id)) return;
      note(id);
      if (change === own || by === ownKept.app()) return;
      const before = waiting.get(change);
      clearTimeout(before?.timer);
      waiting.set(change, {
        item,
        machines: (before?.machines ?? new Map<string, string>()).set(machine, name),
        timer: setTimeout(() => tell(change), gatherMs),
      });
    },
    stop() {
      for (const { timer } of waiting.values()) clearTimeout(timer);
      waiting.clear();
    },
  };
}
