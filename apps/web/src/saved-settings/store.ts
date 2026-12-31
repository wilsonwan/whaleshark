import {
  isForEveryDevice,
  newestSetting,
  savedSettings,
  type PerComputerSettingName,
  type SavedSettingName,
  type SavedSettingValue,
} from "@whaleshark/protocol";
import { useCallback, useSyncExternalStore } from "react";
import { ownKept, sameValue } from "./kept";

type Computer<Name extends SavedSettingName> = Name extends PerComputerSettingName
  ? [computer: string]
  : [];

const listeners = new Map<string, Set<() => void>>();
const readBefore = new Map<string, { text: string | null; value: unknown }>();

const wholeName = (name: SavedSettingName, computer?: string) =>
  computer === undefined ? name : `${name}/${computer}`;

ownKept.onChange((changed) => {
  if (changed === "keyboard.shortcuts") {
    readBefore.delete(changed);
    const saved = ownKept.get(changed);
    const choices = saved
      ? savedSettings["keyboard.shortcuts"].read(saved.value)
      : savedSettings["keyboard.shortcuts"].initial;
    if (choices) {
      const rules = conditions();
      let stale = false;
      for (const slot of Object.keys(rules)) {
        if (
          choices[slot] === null ||
          (!Object.hasOwn(choices, slot) && !Object.hasOwn(previousBindings?.legacy ?? {}, slot))
        )
          continue;
        delete rules[slot];
        stale = true;
      }
      if (stale) return ownKept.keepConditions(JSON.stringify(rules));
    }
    readBindings();
  }
  const names = changed === "" ? [...listeners.keys()] : [changed.split("/", 1)[0]!];
  for (const name of names) for (const listener of listeners.get(name) ?? []) listener();
});

/** The setting's value, or its default when none is stored or this version does not know it. */
export function readSavedSetting<Name extends SavedSettingName>(
  name: Name,
  ...[computer]: Computer<Name>
): SavedSettingValue<Name> {
  const key = wholeName(name, computer);
  const text = ownKept.text(key);
  let known = readBefore.get(key);
  if (known?.text !== text) known = undefined;
  if (!known) {
    const setting = savedSettings[name];
    known = { text, value: setting.read(ownKept.get(key)?.value) ?? setting.initial };
    readBefore.set(key, known);
  }
  return known.value as SavedSettingValue<Name>;
}

/** The setting's value as it is stored, unchecked, or undefined when none is. */
export function storedSetting(name: SavedSettingName): unknown {
  return ownKept.get(name)?.value;
}

/** Keeps the value and tells every listener, also in other windows. A value not allowed is ignored. */
export function writeSavedSetting<Name extends SavedSettingName>(
  name: Name,
  value: SavedSettingValue<Name>,
  ...[computer]: Computer<Name>
) {
  if (savedSettings[name].read(value) !== undefined)
    ownKept.change(wholeName(name, computer), value);
}

/** Keeps a value the app corrected by itself. Every change a person made since the last one wins. */
export function correctSavedSetting<Name extends Exclude<SavedSettingName, PerComputerSettingName>>(
  name: Name,
  value: SavedSettingValue<Name>,
) {
  if (savedSettings[name].read(value) !== undefined) ownKept.correct(name, value);
}

/** Calls the listener after a change of any of the settings, for any computer. Returns a stop. */
export function watchSavedSettings(
  names: readonly (SavedSettingName | "colourTheme")[],
  listener: () => void,
) {
  for (const name of names) {
    const own = listeners.get(name) ?? new Set();
    listeners.set(name, own.add(listener));
  }
  return () => {
    for (const name of names) listeners.get(name)?.delete(listener);
  };
}

/** The setting's value and a function that changes it. */
export function useSavedSetting<Name extends SavedSettingName>(
  name: Name,
  ...computer: Computer<Name>
) {
  const [on] = computer;
  const read = () => readSavedSetting(name, ...computer);
  const watch = useCallback((listener: () => void) => watchSavedSettings([name], listener), [name]);
  const write = useCallback(
    (value: SavedSettingValue<Name>) =>
      writeSavedSetting(name, value, ...((on === undefined ? [] : [on]) as Computer<Name>)),
    [name, on],
  );
  return [useSyncExternalStore(watch, read, read), write] as const;
}

/** A setting as an earlier version kept it, with the value unchecked. */
export interface EarlierSetting {
  name: SavedSettingName;
  computer?: string;
  value: unknown;
}

/**
 * Keeps a value of an earlier version as it is, so that one this version does not know is not lost.
 * With `isNew` it was chosen after the values stored now.
 */
export function keepEarlierSetting({ name, value, computer }: EarlierSetting, isNew: boolean) {
  if (isNew) ownKept.stamp(wholeName(name, computer), value);
  else ownKept.write(wholeName(name, computer), value);
}

export function isSettingStored({ name, computer }: EarlierSetting) {
  return ownKept.text(wholeName(name, computer)) !== null;
}

/**
 * Gives everything saved for one name of a computer to another. It replaces what the new name has,
 * unless that was changed later. A choice that other devices know by the old name is a new change.
 */
export function renameComputer(from: string, to: string) {
  for (const name of Object.keys(savedSettings) as SavedSettingName[]) {
    const setting = savedSettings[name];
    if (setting.perComputer) {
      const [before, after] = [wholeName(name, from), wholeName(name, to)];
      const moved = ownKept.get(before);
      if (!moved) continue;
      const isOlder = newestSetting(ownKept.get(after), moved, ownKept.now()) === "mine";
      const text = ownKept.text(before)!;
      if (isOlder && ownKept.get(after)?.stamp) ownKept.remove(before);
      else if (ownKept.put(after, text)) ownKept.remove(before);
    } else if (setting.kind === "computer") {
      const chosen = ownKept.get(name);
      if (chosen?.value !== from) continue;
      if (isForEveryDevice(name, from)) ownKept.stamp(name, to);
      else ownKept.write(name, to, chosen.stamp);
    }
  }
}

/** Forgets what storage did not take. */
export function resetSavedSettings() {
  ownKept.reset();
  previousBindings = undefined;
}

export type ConditionalKey = { keys: string; when: string };
export type Bindings = Readonly<Record<string, string | null | ConditionalKey>>;

function conditions(): Record<string, unknown> {
  try {
    const stored: unknown = JSON.parse(ownKept.conditionText() ?? "{}");
    if (stored && typeof stored === "object" && !Array.isArray(stored)) return { ...stored };
  } catch {
    return {};
  }
  return {};
}

function conditional(value: unknown): value is ConditionalKey {
  return (
    !!value &&
    typeof value === "object" &&
    "keys" in value &&
    typeof value.keys === "string" &&
    "when" in value &&
    typeof value.when === "string"
  );
}

let previousBindings: { legacy: Bindings; text: string | null; value: Bindings } | undefined;

export function readBindings(): Bindings {
  const legacy = readSavedSetting("keyboard.shortcuts");
  const text = ownKept.conditionText();
  if (previousBindings?.legacy === legacy && previousBindings.text === text)
    return previousBindings.value;
  const rules = conditions();
  const value = Object.fromEntries(
    Object.entries(legacy).map(([slot, keys]) => {
      const rule = rules[slot];
      return [slot, keys === null && conditional(rule) ? rule : keys] as const;
    }),
  );
  previousBindings = { legacy, text, value };
  return value;
}

export const legacyKeys = (bindings: Bindings) =>
  Object.fromEntries(
    Object.entries(bindings).map(
      ([slot, key]) => [slot, typeof key === "string" ? key : null] as const,
    ),
  );

export function writeBindings(bindings: Bindings) {
  const legacy = legacyKeys(bindings);
  if (!savedSettings["keyboard.shortcuts"].read(legacy)) return;
  const rules = conditions();
  const previous = readBindings();
  for (const slot of Object.keys(previous)) {
    if (previous[slot] !== bindings[slot]) delete rules[slot];
  }
  for (const [slot, value] of Object.entries(bindings)) {
    if (value && typeof value === "object") rules[slot] = value;
    else if (previous[slot] !== value || value !== null) delete rules[slot];
  }
  writeSavedSetting("keyboard.shortcuts", legacy);
  if (!sameValue(conditions(), rules)) ownKept.keepConditions(JSON.stringify(rules));
}

const watchBindings = (listener: () => void) =>
  watchSavedSettings(["keyboard.shortcuts"], listener);

export function useBindings() {
  return [useSyncExternalStore(watchBindings, readBindings, readBindings), writeBindings] as const;
}
