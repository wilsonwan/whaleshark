import { hubMethods, savedSettings, serverIdSchema, type Params } from "@whaleshark/protocol";
import type { Kept } from "../saved-settings";

const setting = "hub.computer";
const reachSetting = "hub.reach";
const leftOutSetting = "hub.reachOut";
const storageKey = "whaleshark.hub";

/** A computer by the id of its server, with the name that a person knows it by. */
export type NamedComputer = Params<"hub.remove">;

interface Notes {
  /** The hub that the person chose or confirmed in this app. */
  here: string | null;
  /** The hub through which the person let devices reach computers, chosen or confirmed in this app. */
  reach: string | null;
  members: NamedComputer[];
  removed: NamedComputer[];
  /** The computers that have not taken off an earlier hub yet. */
  left: { hub: string; computers: NamedComputer[] } | null;
}

const noNotes: Notes = { here: null, reach: null, members: [], removed: [], left: null };

export interface ChosenHub {
  /** The computer that is chosen on any device of the person, or null. */
  computer: string | null;
  /** The hub that this app uses. Another device's choice alone never makes it one. */
  used: string | null;
  /** The computers that have not taken off an earlier hub yet. */
  left: readonly NamedComputer[];
  reach: Reach;
}

/** Reaching computers through the hub, for all of them on any device of the person. */
export interface Reach {
  isOn: boolean;
  /** Whether this app does it too. Another device's choice alone never makes it so. */
  isUsed: boolean;
  /** The computers that a person left out. */
  leftOut: readonly string[];
}

const readId = (value: unknown) => serverIdSchema.safeParse(value).data ?? null;
const readNamed = (value: unknown): NamedComputer[] =>
  Array.isArray(value)
    ? value.flatMap((one: unknown) => hubMethods["hub.remove"].params.safeParse(one).data ?? [])
    : [];

function readNotes(value: unknown): Notes {
  if (typeof value !== "object" || value === null) return noNotes;
  const { here, reach, members, removed, left } = value as Record<string, unknown>;
  const { hub, computers } = (left ?? {}) as Record<string, unknown>;
  const earlier = readId(hub);
  return {
    here: readId(here),
    reach: readId(reach),
    members: readNamed(members),
    removed: readNamed(removed),
    left: earlier === null ? null : { hub: earlier, computers: readNamed(computers) },
  };
}

/** Which computer is the hub, and what this app remembers of it. */
export function createHubChoice(kept: Kept, storage: () => Storage = () => localStorage) {
  const listeners = new Set<() => void>();
  let notes = load();
  let state = read();

  function load(): Notes {
    try {
      return readNotes(JSON.parse(storage().getItem(storageKey) ?? "null"));
    } catch {
      return noNotes;
    }
  }

  function note(change: Partial<Notes>) {
    const next = { ...notes, ...change };
    if (JSON.stringify(next) === JSON.stringify(notes)) return;
    notes = next;
    try {
      storage().setItem(storageKey, JSON.stringify(notes));
    } catch {
      return;
    }
  }

  function read(): ChosenHub {
    const computer = readId(kept.get(setting)?.value);
    if (notes.here !== computer) note({ here: null });
    const isOn = savedSettings[reachSetting].read(kept.get(reachSetting)?.value) ?? false;
    const leftOut = savedSettings[leftOutSetting].read(kept.get(leftOutSetting)?.value) ?? [];
    if (!isOn || notes.reach !== notes.here) note({ reach: null });
    return {
      computer,
      used: notes.here,
      left: notes.left?.computers ?? [],
      reach: { isOn, isUsed: notes.reach !== null, leftOut },
    };
  }

  function look() {
    const next = read();
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    for (const listener of listeners) listener();
  }

  const stop = kept.onChange((name) => {
    if (name === "" || [setting, reachSetting, leftOutSetting].includes(name)) look();
  });

  return {
    state: () => state,
    stopUsing() {
      note({ here: null, reach: null });
      look();
    },

    /**
     * The person chose a computer in this app, or null to turn the hub off. A new hub leads to the
     * computers where the earlier one did in this app, or where the choice that is confirmed says so.
     */
    choose(computer: string | null) {
      const { reach, computer: before } = read();
      const leads =
        computer !== null && reach.isOn && (reach.isUsed || (computer === before && !notes.here));
      note({
        here: computer,
        reach: leads ? computer : null,
        members: [],
        ...(notes.left?.hub === computer && { left: null }),
      });
      kept.change(setting, computer);
      if (!leads && reach.isOn) kept.change(reachSetting, false);
      look();
    },

    /** The person lets devices reach the computers through the hub that this app uses, or ends that. */
    letReach(isOn: boolean) {
      note({ reach: isOn ? notes.here : null });
      kept.change(reachSetting, isOn);
      look();
    },
    leaveOut(computer: string, isOut: boolean) {
      const others = state.reach.leftOut.filter((one) => one !== computer);
      kept.change(leftOutSetting, isOut ? [...others, computer] : others);
    },

    /** The computers that joined and those a person removed, as the hub last told them. */
    members: () => notes.members,
    removed: () => notes.removed,
    told: (members: readonly NamedComputer[], removed: readonly NamedComputer[]) =>
      note({ members: [...members], removed: [...removed] }),

    /** The hub that `left` is about. */
    earlier: () => notes.left?.hub,
    leave(hub: string, computers: readonly NamedComputer[]) {
      note({ left: { hub, computers: [...computers] } });
      look();
    },
    cleaned(computers: readonly string[]) {
      const { left } = notes;
      const still = left?.computers.filter(({ computer }) => !computers.includes(computer));
      if (!left || !still) return;
      note({ left: still.length ? { ...left, computers: still } : null });
      look();
    },

    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: stop,
  };
}

export type HubChoice = ReturnType<typeof createHubChoice>;
