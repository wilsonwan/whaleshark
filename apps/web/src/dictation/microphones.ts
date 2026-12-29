import { useSyncExternalStore } from "react";
import { readSavedSetting, watchSavedSettings, writeSavedSetting } from "../saved-settings";

export interface SavedMicrophone {
  id: string;
  /** Empty until the microphone was seen connected. */
  name: string;
}

export const maxMicrophones = 20;
const storageKey = "whaleshark.microphones";
const maxIdLength = 512;
const maxNameLength = 200;

const listeners = new Set<() => void>();

function readEntry(entry: unknown): SavedMicrophone[] {
  const { id, name } = (entry ?? {}) as { id?: unknown; name?: unknown };
  if (typeof id !== "string" || typeof name !== "string") return [];
  if (!id || id.length > maxIdLength) return [];
  return [{ id, name: name.slice(0, maxNameLength) }];
}

function parse(text: string | null): SavedMicrophone[] {
  try {
    const stored: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(stored) ? stored.flatMap(readEntry) : [];
  } catch {
    return [];
  }
}

function storedText() {
  try {
    return localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

function arrange(first: string, stored: readonly SavedMicrophone[]): readonly SavedMicrophone[] {
  if (!first) return [];
  const known = stored.find(({ id }) => id === first) ?? { id: first, name: "" };
  const byId = new Map([[first, known]]);
  for (const entry of stored) if (!byId.has(entry.id)) byId.set(entry.id, entry);
  return [...byId.values()].slice(0, maxMicrophones);
}

let latest: { first: string; text: string | null; order: readonly SavedMicrophone[] } = {
  first: "",
  text: null,
  order: [],
};

/** The microphones of this device, best first. Empty when the system's default is used. */
export function readMicrophones(): readonly SavedMicrophone[] {
  const first = readSavedSetting("dictation.microphone");
  const text = storedText();
  if (first !== latest.first || text !== latest.text)
    latest = { first, text, order: arrange(first, parse(text)) };
  return latest.order;
}

export const microphoneIds = () => readMicrophones().map(({ id }) => id);

function writeList(order: readonly SavedMicrophone[]) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(order));
  } catch {
    // Storage may be full or refused. The first microphone is a saved setting and lasts.
  }
  for (const listener of listeners) listener();
}

function write(order: readonly SavedMicrophone[]) {
  writeSavedSetting("dictation.microphone", order[0]?.id ?? "");
  writeList(order);
}

/** Puts a microphone at the end. Nothing happens when it is there or the list is full. */
export function addMicrophone({ id, name }: SavedMicrophone) {
  const order = readMicrophones();
  if (order.length >= maxMicrophones || order.some((entry) => entry.id === id)) return;
  write([...order, ...readEntry({ id, name })]);
}

export function removeMicrophone(id: string) {
  write(readMicrophones().filter((entry) => entry.id !== id));
}

/** Puts a microphone in the place of another. */
export function moveMicrophone(id: string, target: string) {
  const order = [...readMicrophones()];
  const from = order.findIndex((entry) => entry.id === id);
  const to = order.findIndex((entry) => entry.id === target);
  if (from === -1 || to === -1 || from === to) return;
  order.splice(to, 0, ...order.splice(from, 1));
  write(order);
}

/** Keeps the present names of those in the list. */
export function renameMicrophones(present: readonly SavedMicrophone[]) {
  const order = readMicrophones();
  const names = new Map(present.map(({ id, name }) => [id, name.slice(0, maxNameLength)]));
  if (order.some(({ id, name }) => (names.get(id) ?? name) !== name))
    writeList(order.map(({ id, name }) => ({ id, name: names.get(id) ?? name })));
}

/** The first of the order that is connected. Undefined stands for the system's default. */
export const usedMicrophone = (order: readonly string[], connected: readonly string[]) =>
  order.find((id) => connected.includes(id));

function subscribe(listener: () => void) {
  const stored = ({ key }: StorageEvent) => {
    if (key === storageKey || key === null) listener();
  };
  const stopWatching = watchSavedSettings(["dictation.microphone"], listener);
  listeners.add(listener);
  window.addEventListener("storage", stored);
  return () => {
    stopWatching();
    listeners.delete(listener);
    window.removeEventListener("storage", stored);
  };
}

export const useMicrophones = () =>
  useSyncExternalStore(subscribe, readMicrophones, readMicrophones);
