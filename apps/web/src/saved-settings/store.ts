import {
  savedSettings,
  type PerComputerSettingName,
  type SavedSettingName,
  type SavedSettingValue,
} from "@whaleshark/protocol";
import { useCallback, useSyncExternalStore } from "react";

type Computer<Name extends SavedSettingName> = Name extends PerComputerSettingName
  ? [computer: string]
  : [];

const prefix = "whaleshark.setting.";
const listeners = new Map<string, Set<() => void>>();
/** What storage did not take, by key. It holds until the window closes. */
const unsaved = new Map<string, string>();
const readBefore = new Map<string, { text: string | null; value: unknown }>();

function keyOf(name: SavedSettingName, computer?: string) {
  return prefix + name + (computer === undefined ? "" : "/" + computer);
}

function storedText(key: string): string | null {
  const held = unsaved.get(key);
  if (held !== undefined) return held;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storedValue(text: string | null): unknown {
  try {
    const stored: unknown = JSON.parse(text ?? "null");
    return typeof stored === "object" && stored !== null && "value" in stored
      ? stored.value
      : undefined;
  } catch {
    return undefined;
  }
}

function announce(name: string) {
  for (const listener of listeners.get(name) ?? []) listener();
}

function save(name: SavedSettingName, value: unknown, computer?: string) {
  keep(keyOf(name, computer), JSON.stringify({ value }));
  announce(name);
}

function keep(key: string, text: string): boolean {
  try {
    localStorage.setItem(key, text);
    unsaved.delete(key);
    return true;
  } catch {
    unsaved.set(key, text);
    return false;
  }
}

/** The setting's value, or its default when none is stored or this version does not know it. */
export function readSavedSetting<Name extends SavedSettingName>(
  name: Name,
  ...[computer]: Computer<Name>
): SavedSettingValue<Name> {
  const key = keyOf(name, computer);
  const text = storedText(key);
  let known = readBefore.get(key);
  if (known?.text !== text) known = undefined;
  if (!known) {
    const setting = savedSettings[name];
    known = { text, value: setting.read(storedValue(text)) ?? setting.initial };
    readBefore.set(key, known);
  }
  return known.value as SavedSettingValue<Name>;
}

/** The setting's value as it is stored, unchecked, or undefined when none is. */
export function storedSetting(name: SavedSettingName): unknown {
  return storedValue(storedText(keyOf(name)));
}

/** Keeps the value and tells every listener, also in other windows. A value not allowed is ignored. */
export function writeSavedSetting<Name extends SavedSettingName>(
  name: Name,
  value: SavedSettingValue<Name>,
  ...[computer]: Computer<Name>
) {
  if (savedSettings[name].read(value) !== undefined) save(name, value, computer);
}

/** Calls the listener after a change of any of the settings, for any computer. Returns a stop. */
export function watchSavedSettings(names: readonly SavedSettingName[], listener: () => void) {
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

/** Keeps a value of an earlier version as it is, so that one this version does not know is not lost. */
export function keepEarlierSetting({ name, value, computer }: EarlierSetting) {
  save(name, value, computer);
}

export function isSettingStored({ name, computer }: EarlierSetting) {
  return storedText(keyOf(name, computer)) !== null;
}

/**
 * Gives everything saved for one name of a computer to another. It replaces what the new name has:
 * the old one is only written to before the new one is known, or by an earlier version since.
 */
export function renameComputer(from: string, to: string) {
  for (const name of Object.keys(savedSettings) as SavedSettingName[]) {
    const setting = savedSettings[name];
    if (setting.perComputer) {
      const text = storedText(keyOf(name, from));
      if (text === null) continue;
      if (keep(keyOf(name, to), text)) {
        unsaved.delete(keyOf(name, from));
        localStorage.removeItem(keyOf(name, from));
      }
      announce(name);
    } else if (setting.kind === "computer" && storedValue(storedText(keyOf(name))) === from)
      save(name, to);
  }
}

/** Forgets what storage did not take. */
export function resetSavedSettings() {
  unsaved.clear();
}

globalThis.addEventListener?.("storage", ({ key }) => {
  if (key === null) {
    unsaved.clear();
    for (const name of listeners.keys()) announce(name);
  } else if (key.startsWith(prefix)) {
    unsaved.delete(key);
    announce(key.slice(prefix.length).split("/", 1)[0]!);
  }
});
