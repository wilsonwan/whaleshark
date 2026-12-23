import { hubMethods, serverIdSchema, type Params } from "@whaleshark/protocol";
import type { Kept } from "../saved-settings";

const setting = "hub.computer";
const storageKey = "whaleshark.hub";

/** A computer by the id of its server, with the name that a person knows it by. */
export type NamedComputer = Params<"hub.remove">;

interface Notes {
  /** The hub that the person chose or confirmed in this app. */
  here: string | null;
  members: NamedComputer[];
  removed: NamedComputer[];
  /** The computers that have not taken off an earlier hub yet. */
  left: { hub: string; computers: NamedComputer[] } | null;
}

const noNotes: Notes = { here: null, members: [], removed: [], left: null };

export interface ChosenHub {
  /** The computer that is chosen on any device of the person, or null. */
  computer: string | null;
  /** The hub that this app uses. Another device's choice alone never makes it one. */
  used: string | null;
  /** The computers that have not taken off an earlier hub yet. */
  left: readonly NamedComputer[];
}

const readId = (value: unknown) => serverIdSchema.safeParse(value).data ?? null;
const readNamed = (value: unknown): NamedComputer[] =>
  Array.isArray(value)
    ? value.flatMap((one: unknown) => hubMethods["hub.remove"].params.safeParse(one).data ?? [])
    : [];

function readNotes(value: unknown): Notes {
  if (typeof value !== "object" || value === null) return noNotes;
  const { here, members, removed, left } = value as Record<string, unknown>;
  const { hub, computers } = (left ?? {}) as Record<string, unknown>;
  const earlier = readId(hub);
  return {
    here: readId(here),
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
    return { computer, used: notes.here, left: notes.left?.computers ?? [] };
  }

  function look() {
    const next = read();
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    for (const listener of listeners) listener();
  }

  const stop = kept.onChange((name) => {
    if (name === setting || name === "") look();
  });

  return {
    state: () => state,

    /** The person chose a computer in this app, or null to turn the hub off. */
    choose(computer: string | null) {
      note({
        here: computer,
        members: [],
        ...(notes.left?.hub === computer && { left: null }),
      });
      kept.change(setting, computer);
      look();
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
