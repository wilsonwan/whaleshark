import type { Bindings } from "../saved-settings";
import {
  acceptsNative,
  browserKeys,
  allCommands,
  type WithKeys,
  commandsWith,
  keysInPlace,
  overlap,
  sameKeys,
  shortcutId,
  type AppCommand,
  withoutKeys,
} from "../commands";

const has = (command: AppCommand, keys: string) =>
  command.shortcuts.some((own) => sameKeys(own, keys));

export function whenAssigned(command: WithKeys, keys: string, choices: Bindings) {
  return keysInPlace(command.id, choices, command.normalShortcut).find((one) =>
    sameKeys(keys, one.keys),
  )?.when;
}

/** Includes a usual key that is temporarily off. */
function holders(command: WithKeys, keys: string, choices: Bindings, when?: string) {
  return allCommands().filter(
    (other) =>
      other.id !== command.id &&
      keysInPlace(other.id, choices, other.normalShortcut).some(
        (one) => sameKeys(one.keys, keys) && overlap(command.id, other.id, when, one.when),
      ),
  );
}

const isUsualSendNext = ({ id, normalShortcut }: WithKeys, keys: string, choices: Bindings) =>
  id === "session.sendNext" &&
  !!normalShortcut &&
  keysInPlace(id, choices, normalShortcut).every(
    (one) => one.isUsual || !sameKeys(one.keys, keys),
  ) &&
  sameKeys(normalShortcut, keys);

export interface Taken {
  holders: readonly AppCommand[];
  /** The control of the built-in browser that has the keys. */
  control: string | undefined;
  /** Whether both can have the keys. */
  canShare: boolean;
}

/** Who has the keys that are new for the command in `next`, or undefined when they are free. */
export function whoHas(
  command: WithKeys,
  keys: string,
  choices: Bindings,
  next: Bindings,
): Taken | undefined {
  const when = whenAssigned(command, keys, next);
  const others = holders(command, keys, choices, when);
  const isControlTaken = allCommands().some(
    (other) =>
      has(other, keys) &&
      acceptsNative(other.id, "browser") &&
      overlap(other.id, other.id, whenAssigned(other, keys, choices), "inPreview"),
  );
  const control =
    acceptsNative(command.id, "browser") &&
    overlap(command.id, command.id, when, "inPreview") &&
    !isControlTaken
      ? browserKeys.find((one) => one.keys === keys)?.name
      : undefined;
  if (!others.length && !control) return undefined;
  const canShare =
    (!isUsualSendNext(command, keys, next) ||
      others.every((other) => whenAssigned(other, keys, choices))) &&
    others.some((other) => when || !isUsualSendNext(other, keys, choices));
  return { holders: others, control, canShare };
}

export const takenAway = (choices: Bindings, from: readonly AppCommand[], keys: string) =>
  from.reduce((next, command) => withoutKeys(next, command, keys), choices);

export interface Shared {
  keys: string;
  other: AppCommand;
  /** The one that runs where both can. */
  first: AppCommand;
}

/** The keys of the command that another one has too, where the two can meet. */
export function sharedKeys(commands: readonly AppCommand[], choices: Bindings) {
  const grouped = new Map<string, AppCommand[]>();
  for (const command of commands)
    for (const keys of command.shortcuts) {
      const id = shortcutId(keys);
      const entries = grouped.get(id) ?? [];
      entries.push(command);
      grouped.set(id, entries);
    }
  return (command: AppCommand): Shared[] =>
    command.shortcuts.flatMap((keys) => {
      const candidates = grouped.get(shortcutId(keys));
      if (!candidates || candidates.length < 2) return [];
      const when = whenAssigned(command, keys, choices);
      const order = commandsWith((one) => sameKeys(one, keys), candidates);
      return order
        .filter(
          (other) =>
            other.id !== command.id &&
            overlap(command.id, other.id, when, whenAssigned(other, keys, choices)),
        )
        .map((other) => ({
          keys,
          other,
          first: order.find(({ id }) => id === command.id || id === other.id)!,
        }));
    });
}
