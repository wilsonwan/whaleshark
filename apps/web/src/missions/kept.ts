import { useSyncExternalStore } from "react";

/** What `JSON.parse` gives, or null for text that cannot be read. */
function valueIn(text: string | null): unknown {
  try {
    return JSON.parse(text ?? "null") as unknown;
  } catch {
    return null;
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const oneOf = <Value>(
  options: readonly { value: Value }[],
  value: unknown,
  initial: Value,
) => options.find((option) => option.value === value)?.value ?? initial;

export const yesNo = (value: unknown, initial: boolean) =>
  typeof value === "boolean" ? value : initial;

/**
 * What the person chose on this device, under one key of its storage. The windows follow each
 * other, and what storage does not take holds for as long as the window is open. `parse` gets what
 * was stored, or null, and gives a whole value whatever it gets.
 */
export function keptOnDevice<Kept extends object>(
  storageKey: string,
  parse: (stored: unknown) => Kept,
) {
  const listeners = new Set<() => void>();
  let unsaved: string | undefined;
  let last: { text: string | null; kept: Kept } | undefined;

  function storedText() {
    if (unsaved !== undefined) return unsaved;
    try {
      return localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  }

  function read(): Kept {
    const text = storedText();
    if (last?.text !== text || !last) last = { text, kept: parse(valueIn(text)) };
    return last.kept;
  }

  function announce() {
    for (const listener of listeners) listener();
  }

  function changedElsewhere({ key }: StorageEvent) {
    if (key === null || key === storageKey) announce();
  }

  function subscribe(listener: () => void) {
    if (!listeners.size) window.addEventListener("storage", changedElsewhere);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) window.removeEventListener("storage", changedElsewhere);
    };
  }

  return {
    read,
    keep: (next: Partial<Kept>) => {
      const text = JSON.stringify({ ...read(), ...next });
      try {
        localStorage.setItem(storageKey, text);
        unsaved = undefined;
      } catch {
        unsaved = text;
      }
      announce();
    },
    use: () => useSyncExternalStore(subscribe, read, read),
  };
}
