import { savedSettings } from "@whaleshark/protocol";
import { refusal } from "./choices";
import { shortcutId } from "./shortcuts";

/** The setting `keyboard.shortcuts`. The names stand in the order in which their keys were chosen. */
export type KeyChoices = Readonly<Record<string, string | null>>;

export const mostKeys = 4;

/** The names a command has in the setting: its own for the first key, and one for each further key. */
const placesOf = (id: string) =>
  Array.from({ length: mostKeys }, (_, index) => (index === 0 ? id : `${id}/${index + 1}`));

export interface KeyInPlace {
  place: string;
  keys: string;
  /** Whether it is the usual key, which nobody chose. */
  isUsual: boolean;
}

const isReadable = (keys: string | null | undefined): keys is string => !!keys && !refusal(keys);

/** Two shortcuts that this app can read are the same, however they are written. */
export const sameKeys = (a: string, b: string) => a === b || shortcutId(a) === shortcutId(b);

/** The keys of a command, the first one first. What cannot be read is left out. */
export function keysInPlace(id: string, choices: KeyChoices, usual?: string): KeyInPlace[] {
  return placesOf(id).flatMap((place): KeyInPlace[] => {
    const keys = choices[place];
    if (isReadable(keys)) return [{ place, keys, isUsual: false }];
    return place === id && keys !== null && usual ? [{ place, keys: usual, isUsual: true }] : [];
  });
}

/** The same without a key that an earlier place has too. */
export function differentKeys(id: string, choices: KeyChoices, usual?: string): string[] {
  const found: string[] = [];
  for (const { keys } of keysInPlace(id, choices, usual))
    if (!found.some((other) => sameKeys(other, keys))) found.push(keys);
  return found;
}

/** A command as far as its keys go. `shortcuts` are those in use. */
export interface WithKeys {
  id: string;
  normalShortcut?: string;
  shortcuts: readonly string[];
}

/** The place for one more key, unless the command has as many as it can have. */
export function freePlace(command: WithKeys, choices: KeyChoices): string | undefined {
  const { id, normalShortcut: usual, shortcuts } = command;
  if (shortcuts.length >= mostKeys) return undefined;
  return placesOf(id).find((place) => {
    const keys = choices[place];
    const isUsualInUse = place === id && !!usual && shortcuts.includes(usual);
    return keys === null || (keys === undefined && !isUsualInUse);
  });
}

/** With a place set anew. The last name is the newest, so it is taken out first. */
function withPlace(choices: KeyChoices, place: string, keys: string | null | undefined) {
  const { [place]: _, ...others } = choices;
  return keys === undefined ? others : { ...others, [place]: keys };
}

/** With the keys for the command: in place of the ones it has, or else as one more. */
export function withKeys(
  choices: KeyChoices,
  command: WithKeys,
  keys: string,
  inPlaceOf?: string,
): KeyChoices {
  const { id, normalShortcut: usual } = command;
  const place =
    inPlaceOf === undefined
      ? freePlace(command, choices)
      : keysInPlace(id, choices, usual).find((one) => sameKeys(one.keys, inPlaceOf))?.place;
  if (!place) return choices;
  const isUsual = place === id && !!usual && sameKeys(keys, usual);
  return withPlace(choices, place, isUsual ? undefined : keys);
}

/** Without the keys for the command. Its other keys stay in their places. */
export function withoutKeys(
  choices: KeyChoices,
  { id, normalShortcut: usual }: Omit<WithKeys, "shortcuts">,
  keys: string,
): KeyChoices {
  return keysInPlace(id, choices, usual)
    .filter((one) => sameKeys(one.keys, keys))
    .reduce(
      (next, { place }) => withPlace(next, place, place === id && usual ? null : undefined),
      choices,
    );
}

/** The command as it came. */
export function withUsualKeys(
  choices: KeyChoices,
  { id, normalShortcut: usual }: Omit<WithKeys, "shortcuts">,
): KeyChoices {
  const chosen = keysInPlace(id, choices, usual).filter(({ isUsual }) => !isUsual);
  const places = [...chosen.map(({ place }) => place), ...(choices[id] === null ? [id] : [])];
  return places.reduce((next, place) => withPlace(next, place, undefined), choices);
}

export const isKept = (choices: KeyChoices) =>
  savedSettings["keyboard.shortcuts"].read(choices) !== undefined;
