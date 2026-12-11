import { useState } from "react";
import { shortcutModes, type ShortcutMode } from "./display";

export const shortcutModeKey = "whaleshark.dictation.shortcutMode";

/** The stored mode, or Auto when it is missing, unknown or cannot be read. */
export function loadShortcutMode(): ShortcutMode {
  try {
    const stored = globalThis.localStorage?.getItem(shortcutModeKey);
    return shortcutModes.find((mode) => mode === stored) ?? "auto";
  } catch {
    return "auto";
  }
}

/** Stores the mode. When storage is full or blocked, the mode holds only until the page closes. */
export function saveShortcutMode(mode: ShortcutMode) {
  try {
    globalThis.localStorage?.setItem(shortcutModeKey, mode);
  } catch {
    return;
  }
}

export function useShortcutMode(): [ShortcutMode, (mode: ShortcutMode) => void] {
  const [mode, setMode] = useState(loadShortcutMode);
  return [
    mode,
    (next) => {
      setMode(next);
      saveShortcutMode(next);
    },
  ];
}
