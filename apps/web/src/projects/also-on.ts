import { useSyncExternalStore } from "react";
import type { Computer } from "./computers";

const storageKey = "whaleshark.projects-also-on";

/** What the person last chose for a computer when adding a project. */
type Choices = Readonly<Record<string, boolean>>;

const listeners = new Set<() => void>();
let unsaved: Choices | undefined;
let shown: { text: string | null; choices: Choices } = { text: null, choices: {} };

function parse(text: string | null): Choices {
  try {
    const stored: unknown = JSON.parse(text ?? "{}");
    return Object.fromEntries(
      Object.entries(stored ?? {}).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    );
  } catch {
    return {};
  }
}

function read(): Choices {
  if (unsaved) return unsaved;
  let text: string | null;
  try {
    text = localStorage.getItem(storageKey);
  } catch {
    return shown.choices;
  }
  if (text !== shown.text) shown = { text, choices: parse(text) };
  return shown.choices;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function choose(machine: string, on: boolean) {
  const next = { ...read(), [machine]: on };
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
    unsaved = undefined;
  } catch {
    unsaved = next;
  }
  for (const listener of listeners) listener();
}

/** Which other computers get a project that is added: those connected, until the person chooses. */
export function useAlsoOn(computers: readonly Computer[]) {
  const choices = useSyncExternalStore(subscribe, read, read);
  const isOn = ({ id, isReady }: Computer) => choices[id] ?? isReady;
  return { isOn, choose, chosen: computers.filter(isOn).map(({ id }) => id) };
}

export function resetAlsoOn() {
  unsaved = undefined;
  localStorage.removeItem(storageKey);
}
