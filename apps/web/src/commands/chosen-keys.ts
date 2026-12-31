import { legacyKeys, type Bindings } from "../saved-settings/store";
import { readRule } from "./conditions";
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
  when?: string;
}

const isReadable = (keys: string | null | undefined): keys is string => !!keys && !refusal(keys);

/** Two shortcuts that this app can read are the same, however they are written. */
export const sameKeys = (a: string, b: string) => a === b || shortcutId(a) === shortcutId(b);

/** The keys of a command, the first one first. What cannot be read is left out. */
export function keysInPlace(id: string, choices: Bindings, usual?: string): KeyInPlace[] {
  return placesOf(id).flatMap((place): KeyInPlace[] => {
    const keys = choices[place];
    if (keys && typeof keys === "object") {
      return isReadable(keys.keys) && readRule(keys.when)
        ? [{ place, keys: keys.keys, when: keys.when, isUsual: false }]
        : [];
    }
    if (isReadable(keys)) return [{ place, keys, isUsual: false }];
    return place === id && keys !== null && usual ? [{ place, keys: usual, isUsual: true }] : [];
  });
}

/** The same without a key that an earlier place has too. */
export function differentKeys(id: string, choices: Bindings, usual?: string): string[] {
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
export function freePlace(command: WithKeys, choices: Bindings): string | undefined {
  const { id, normalShortcut: usual, shortcuts } = command;
  if (shortcuts.length >= mostKeys) return undefined;
  return placesOf(id).find((place) => {
    const keys = choices[place];
    const isUsualInUse = place === id && !!usual && shortcuts.includes(usual);
    return keys === null || (keys === undefined && !isUsualInUse);
  });
}

/** With a place set anew. The last name is the newest, so it is taken out first. */
function withPlace(choices: Bindings, place: string, keys: Bindings[string] | undefined): Bindings {
  const { [place]: _, ...others } = choices;
  return keys === undefined ? others : { ...others, [place]: keys };
}

/** With the keys for the command: in place of the ones it has, or else as one more. */
export function withKeys(
  choices: KeyChoices,
  command: WithKeys,
  keys: string,
  inPlaceOf?: string,
): KeyChoices;
export function withKeys(
  choices: Bindings,
  command: WithKeys,
  keys: string,
  inPlaceOf?: string,
  when?: string,
): Bindings;
export function withKeys(
  choices: Bindings,
  command: WithKeys,
  keys: string,
  inPlaceOf?: string,
  when?: string,
): Bindings {
  const { id, normalShortcut: usual } = command;
  const place =
    inPlaceOf === undefined
      ? freePlace(command, choices)
      : keysInPlace(id, choices, usual).find((one) => sameKeys(one.keys, inPlaceOf))?.place;
  if (!place) return choices;
  const prior = choices[place];
  const rule = when ?? (prior && typeof prior === "object" ? prior.when : "");
  if (rule) return withPlace(choices, place, { keys, when: rule });
  const isUsual = place === id && !!usual && sameKeys(keys, usual);
  return withPlace(choices, place, isUsual ? undefined : keys);
}

/** Without the keys for the command. Its other keys stay in their places. */
export function withoutKeys(
  choices: KeyChoices,
  command: Omit<WithKeys, "shortcuts">,
  keys: string,
): KeyChoices;
export function withoutKeys(
  choices: Bindings,
  command: Omit<WithKeys, "shortcuts">,
  keys: string,
): Bindings;
export function withoutKeys(
  choices: Bindings,
  { id, normalShortcut: usual }: Omit<WithKeys, "shortcuts">,
  keys: string,
): Bindings {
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
  command: Omit<WithKeys, "shortcuts">,
): KeyChoices;
export function withUsualKeys(choices: Bindings, command: Omit<WithKeys, "shortcuts">): Bindings;
export function withUsualKeys(
  choices: Bindings,
  { id, normalShortcut: usual }: Omit<WithKeys, "shortcuts">,
): Bindings {
  const chosen = keysInPlace(id, choices, usual).filter(({ isUsual }) => !isUsual);
  const places = [...chosen.map(({ place }) => place), ...(choices[id] === null ? [id] : [])];
  return places.reduce((next, place) => withPlace(next, place, undefined), choices);
}

export const isKept = (choices: Bindings) =>
  savedSettings["keyboard.shortcuts"].read(legacyKeys(choices)) !== undefined;
