import { savedSettings } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { readSavedSetting, watchSavedSettings } from "../saved-settings/store";

export const modes = savedSettings.theme.values;
export const fontPresets = savedSettings.font.values;
export const uiScales = savedSettings.interfaceSize.values;
export const textSizes = savedSettings.messageTextSize.values;
export const codeFonts = savedSettings.codeFont.values;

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

function readAppearance(): Appearance {
  return {
    mode: readSavedSetting("theme"),
    font: readSavedSetting("font"),
    scale: readSavedSetting("interfaceSize"),
    messageSize: readSavedSetting("messageTextSize"),
    codeSize: readSavedSetting("codeTextSize"),
    codeFont: readSavedSetting("codeFont"),
  };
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

let current = readAppearance();
let stopWatching: (() => void) | undefined;
const listeners = new Set<() => void>();

function refresh() {
  current = readAppearance();
  applyAppearance(current);
  for (const listener of listeners) listener();
}

/** Applies the saved appearance and follows its changes. Call it once, before the first render. */
export function initAppearance() {
  stopWatching?.();
  stopWatching = watchSavedSettings(
    ["theme", "font", "interfaceSize", "messageTextSize", "codeTextSize", "codeFont"],
    refresh,
  );
  refresh();
}

export function getAppearance(): Appearance {
  return current;
}

/** Calls the listener after a change is on the document root. Returns a stop. */
export function subscribeAppearance(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(subscribeAppearance, getAppearance, getAppearance);
}
