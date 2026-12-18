import { useSyncExternalStore } from "react";

export const modes = ["system", "light", "dark"] as const;
export const fontPresets = ["geist", "inter", "system"] as const;
export const uiScales = ["compact", "default", "comfortable"] as const;
export const textSizes = ["small", "default", "large", "larger"] as const;
export const codeFonts = ["match", "geist-mono", "jetbrains-mono", "system"] as const;

export type Mode = (typeof modes)[number];
export type FontPreset = (typeof fontPresets)[number];
export type UiScale = (typeof uiScales)[number];
export type TextSize = (typeof textSizes)[number];
export type CodeFont = (typeof codeFonts)[number];

export interface Appearance {
  mode: Mode;
  font: FontPreset;
  scale: UiScale;
  /** The size of message text, on top of the scale. */
  messageSize: TextSize;
  /** The size of code, on top of the scale. */
  codeSize: TextSize;
  codeFont: CodeFont;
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

export const textSizeLabels: Record<TextSize, string> = {
  small: "Small",
  default: "Default",
  large: "Large",
  larger: "Larger",
};

export const textSizePercent: Record<TextSize, number> = {
  small: 90,
  default: 100,
  large: 112,
  larger: 125,
};

export const codeFontLabels: Record<CodeFont, string> = {
  match: "Same as the font",
  "geist-mono": "Geist Mono",
  "jetbrains-mono": "JetBrains Mono",
  system: "System",
};

export const defaultAppearance: Appearance = Object.freeze({
  mode: "system",
  font: "geist",
  scale: "default",
  messageSize: "default",
  codeSize: "default",
  codeFont: "match",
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
    messageSize: pick(textSizes, record.messageSize, defaultAppearance.messageSize),
    codeSize: pick(textSizes, record.codeSize, defaultAppearance.codeSize),
    codeFont: pick(codeFonts, record.codeFont, defaultAppearance.codeFont),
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
    return;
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
  root.dataset.messageSize = appearance.messageSize;
  root.dataset.codeSize = appearance.codeSize;
  root.dataset.codeFont = appearance.codeFont;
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
  if (JSON.stringify(next) === JSON.stringify(current)) return;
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

export function useAppearance(): Appearance {
  return useSyncExternalStore(subscribeAppearance, getAppearance, getAppearance);
}
