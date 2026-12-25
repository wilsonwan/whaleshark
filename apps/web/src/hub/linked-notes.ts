import { serverIdSchema } from "@whaleshark/protocol";

const storageKey = "whaleshark.linked-computers";

/** `uses`: its agents may use the others. `takes`: it takes work from them. */
export const linkSwitches = ["uses", "takes"] as const;
export type LinkSwitch = (typeof linkSwitches)[number];

/**
 * A computer that the person switched on in this app, with the connection it was behind then: a
 * computer that takes over the id of another one is not the one that the person meant.
 */
export interface Confirmed {
  computer: string;
  machine: string;
}

/** A computer that has not switched off yet what the person switched off here. */
export interface SwitchedOff {
  computer: string;
  hub: string;
  uses: boolean;
  takes: boolean;
}

interface Notes {
  /** The hub that the confirmations are for. */
  hub: string | null;
  uses: readonly Confirmed[];
  takes: readonly Confirmed[];
  off: readonly SwitchedOff[];
}

const noNotes: Notes = { hub: null, uses: [], takes: [], off: [] };

const isId = (value: unknown): value is string => serverIdSchema.safeParse(value).success;
const readList = <T>(value: unknown, read: (fields: Record<string, unknown>) => T | undefined) =>
  Array.isArray(value)
    ? value.flatMap((one: unknown) => {
        const found =
          typeof one === "object" && one ? read(one as Record<string, unknown>) : undefined;
        return found === undefined ? [] : [found];
      })
    : [];

const readConfirmed = ({ computer, machine }: Record<string, unknown>): Confirmed | undefined =>
  isId(computer) && typeof machine === "string" ? { computer, machine } : undefined;
const readOff = ({
  computer,
  hub,
  uses,
  takes,
}: Record<string, unknown>): SwitchedOff | undefined =>
  isId(computer) && isId(hub)
    ? { computer, hub, uses: uses === true, takes: takes === true }
    : undefined;

function readNotes(value: unknown): Notes {
  if (typeof value !== "object" || value === null) return noNotes;
  const { hub, uses, takes, off } = value as Record<string, unknown>;
  return {
    hub: isId(hub) ? hub : null,
    uses: readList(uses, readConfirmed),
    takes: readList(takes, readConfirmed),
    off: readList(off, readOff),
  };
}

/**
 * What the person switched on and off in this app. It stays on this device: a setting that the
 * computers share also passes through the hub, which could then switch on what it likes.
 */
export function createLinkedNotes(storage: () => Storage = () => localStorage) {
  let held = noNotes;
  let isUnsaved = false;

  function read(): Notes {
    if (isUnsaved) return held;
    try {
      held = readNotes(JSON.parse(storage().getItem(storageKey) ?? "null"));
    } catch {
      return held;
    }
    return held;
  }

  function write(change: Partial<Notes>) {
    const before = read();
    const next = { ...before, ...change };
    if (JSON.stringify(next) === JSON.stringify(before)) return;
    held = next;
    try {
      storage().setItem(storageKey, JSON.stringify(next));
      isUnsaved = false;
    } catch {
      isUnsaved = true;
    }
  }

  const offOf = (computer: string) => read().off.find((one) => one.computer === computer);

  function forget(which: LinkSwitch, computer: string) {
    write({ [which]: read()[which].filter((one) => one.computer !== computer) });
  }

  function clearOff(computer: string, switches: readonly LinkSwitch[]) {
    const before = offOf(computer);
    if (!before) return;
    const next = { ...before };
    for (const which of switches) next[which] = false;
    const others = read().off.filter((one) => one.computer !== computer);
    write({ off: next.uses || next.takes ? [...others, next] : others });
  }

  return {
    read,
    offOf,
    forget,
    clearOff,

    isConfirmed: (which: LinkSwitch, computer: string, machine: string) =>
      read()[which].some((one) => one.computer === computer && one.machine === machine),

    /** Confirmations are for one hub. True when there is another one now. */
    useHub(hub: string | null): boolean {
      if (read().hub === hub) return false;
      write({ hub, uses: [], takes: [] });
      return true;
    },

    confirm(which: LinkSwitch, one: Confirmed) {
      const others = read()[which].filter(({ computer }) => computer !== one.computer);
      write({ [which]: [...others, one] });
    },

    switchOff(which: LinkSwitch, computer: string, hub: string) {
      forget(which, computer);
      const before = offOf(computer);
      const same = before?.hub === hub ? before : { computer, hub, uses: false, takes: false };
      const others = read().off.filter((one) => one.computer !== computer);
      write({ off: [...others, { ...same, [which]: true }] });
    },
  };
}
