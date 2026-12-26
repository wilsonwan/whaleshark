import {
  computerOfSetting,
  computerSettingName,
  listedComputerSchema,
  sameComputer,
  savedSettings,
  type ListedComputer,
} from "@whaleshark/protocol";
import type { Kept } from "../saved-settings";

const hiddenName = "computers.hidden";

/**
 * The person's computers, as every device of the person has them. It lies among the saved settings,
 * one for each computer, so it travels as they do. A computer that was forgotten is null there.
 */
export function createComputerList(kept: Kept, isOn: () => boolean) {
  const listeners = new Set<() => void>();
  let entries: readonly ListedComputer[] | undefined;

  function changed() {
    entries = undefined;
    for (const listener of listeners) listener();
  }

  function read(id: string): ListedComputer | null | undefined {
    const stored = kept.get(computerSettingName(id));
    if (!stored) return undefined;
    if (stored.value === null) return null;
    const computer = listedComputerSchema.safeParse(stored.value);
    return computer.success && computer.data.id === id ? computer.data : undefined;
  }

  const { read: readHidden, initial, max } = savedSettings[hiddenName];
  const hidden = () => readHidden(kept.get(hiddenName)?.value) ?? initial;

  kept.onChange((name) => {
    if (
      name === "" ||
      name === "sameEverywhere" ||
      name === hiddenName ||
      computerOfSetting(name) !== undefined
    )
      changed();
  });

  return {
    /** The computers a person sees, by name. Empty while this device shares nothing. */
    entries(): readonly ListedComputer[] {
      if (entries) return entries;
      const away = hidden();
      entries = isOn()
        ? kept
            .names()
            .flatMap((name) => {
              const id = computerOfSetting(name);
              const computer = id !== undefined && !away.includes(id) && read(id);
              return computer ? [computer] : [];
            })
            .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
        : [];
      return entries;
    },

    /**
     * Keeps what a computer says about itself. One that was forgotten stays so, unless the person
     * connected to it `anew`.
     */
    saw(computer: ListedComputer, anew = false) {
      if (!isOn()) return;
      const name = computerSettingName(computer.id);
      const known = read(computer.id);
      if ((known === null && !anew) || (known && sameComputer(known, computer))) return;
      kept.stamp(name, listedComputerSchema.parse(computer));
    },

    visible: (id: string) => isOn() && !hidden().includes(id) && read(id) !== null,

    forget: (id: string) => kept.stamp(computerSettingName(id), null),

    hide: (id: string) =>
      kept.change(hiddenName, [...hidden().filter((one) => one !== id), id].slice(-max)),

    show(id: string) {
      if (hidden().includes(id))
        kept.change(
          hiddenName,
          hidden().filter((one) => one !== id),
        );
    },

    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type ComputerList = ReturnType<typeof createComputerList>;
