import {
  acceptsNative,
  browserKeys,
  allCommands,
  type WithKeys,
  commandsWith,
  keysInPlace,
  overlap,
  sameKeys,
  type AppCommand,
  type KeyChoices,
  withoutKeys,
} from "../commands";

const has = (command: AppCommand, keys: string) =>
  command.shortcuts.some((own) => sameKeys(own, keys));

/** The other commands that have the keys and can meet the command, with a usual key that is off now. */
function holders(command: WithKeys, keys: string, choices: KeyChoices) {
  return allCommands().filter(
    (other) =>
      other.id !== command.id &&
      overlap(command.id, other.id) &&
      keysInPlace(other.id, choices, other.normalShortcut).some((one) => sameKeys(one.keys, keys)),
  );
}

/** Send and go to next does without its usual key as soon as another command has it. */
const givesWay = ({ id, normalShortcut }: WithKeys, keys: string, choices: KeyChoices) =>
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
  choices: KeyChoices,
  next: KeyChoices,
): Taken | undefined {
  const others = holders(command, keys, choices);
  const isControlTaken = allCommands().some(
    (other) => has(other, keys) && acceptsNative(other.id, "browser"),
  );
  const control =
    acceptsNative(command.id, "browser") && !isControlTaken
      ? browserKeys.find((one) => one.keys === keys)?.name
      : undefined;
  if (!others.length && !control) return undefined;
  const canShare =
    !givesWay(command, keys, next) && others.some((other) => !givesWay(other, keys, choices));
  return { holders: others, control, canShare };
}

export const takenAway = (choices: KeyChoices, from: readonly AppCommand[], keys: string) =>
  from.reduce((next, command) => withoutKeys(next, command, keys), choices);

export interface Shared {
  keys: string;
  other: AppCommand;
  /** The one that runs where both can. */
  first: AppCommand;
}

/** The keys of the command that another one has too, where the two can meet. */
export function sharedKeys(command: AppCommand): Shared[] {
  return command.shortcuts.flatMap((keys) => {
    const order = commandsWith((one) => sameKeys(one, keys));
    return order
      .filter((other) => other.id !== command.id && overlap(command.id, other.id))
      .map((other) => ({
        keys,
        other,
        first: order.find(({ id }) => id === command.id || id === other.id)!,
      }));
  });
}
