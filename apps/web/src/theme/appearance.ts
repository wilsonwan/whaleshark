import { useSyncExternalStore } from "react";

/*
  The one owner of the appearance: the colour mode, the font preset and the UI scale.
  A choice is kept per client in local storage and applied as attributes on the document
  root, which the token stylesheet reads. Nothing else changes, so no component re-renders
  for it. Later code changes the appearance only through setAppearance.
*/

export const modes = ["system", "light", "dark"] as const;
export const fontPresets = ["geist", "inter", "system"] as const;
export const uiScales = ["compact", "default", "comfortable"] as const;

export type Mode = (typeof modes)[number];
export type FontPreset = (typeof fontPresets)[number];
export type UiScale = (typeof uiScales)[number];

export interface Appearance {
  mode: Mode;
  font: FontPreset;
  scale: UiScale;
}

export const modeLabels: Record<Mode, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

export const fontPresetLabels: Record<FontPreset, string> = {
  geist: "Geist",
  inter: "Inter and JetBrains Mono",
  system: "System",
};

export const uiScaleLabels: Record<UiScale, string> = {
  compact: "Compact",
  default: "Default",
  comfortable: "Comfortable",
};

export const defaultAppearance: Appearance = Object.freeze({
  mode: "system",
  font: "geist",
  scale: "default",
});

export const storageKey = "whaleshark.appearance";

function pick<T extends string>(allowed: readonly T[], value: unknown, fallback: T): T {
  return allowed.find((option) => option === value) ?? fallback;
}

/** Reads a stored value. Anything unknown or malformed falls back to the default for it. */
export function parseAppearance(raw: string | null | undefined): Appearance {
  let stored: unknown;
  try {
    stored = raw ? JSON.parse(raw) : undefined;
  } catch {
    stored = undefined;
  }
  const record: Record<string, unknown> =
    typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>) : {};
  return {
    mode: pick(modes, record.mode, defaultAppearance.mode),
    font: pick(fontPresets, record.font, defaultAppearance.font),
    scale: pick(uiScales, record.scale, defaultAppearance.scale),
  };
}

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

export function loadAppearance(): Appearance {
  try {
    return parseAppearance(storage()?.getItem(storageKey));
  } catch {
    return { ...defaultAppearance };
  }
}

function save(appearance: Appearance) {
  try {
    storage()?.setItem(storageKey, JSON.stringify(appearance));
  } catch {
    // Storage is full or blocked. The choice still applies for this run.
  }
}

/** Writes the appearance to the document root. This is the only state it changes. */
export function applyAppearance(
  appearance: Appearance,
  root: HTMLElement = document.documentElement,
) {
  root.dataset.mode = appearance.mode;
  root.dataset.font = appearance.font;
  root.dataset.scale = appearance.scale;
}

let current: Appearance = { ...defaultAppearance };
const listeners = new Set<() => void>();

/** Restores the stored appearance. Call it once, before the first render. */
export function initAppearance() {
  current = loadAppearance();
  applyAppearance(current);
}

export function getAppearance(): Appearance {
  return current;
}

export function setAppearance(change: Partial<Appearance>) {
  const next = parseAppearance(JSON.stringify({ ...current, ...change }));
  if (next.mode === current.mode && next.font === current.font && next.scale === current.scale) {
    return;
  }
  current = next;
  applyAppearance(current);
  save(current);
  for (const listener of listeners) listener();
}

export function subscribeAppearance(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** For the controls that change the appearance. Other components never need it. */
export function useAppearance(): Appearance {
  return useSyncExternalStore(subscribeAppearance, getAppearance, getAppearance);
}
