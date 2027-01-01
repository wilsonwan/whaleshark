import { colourThemeSchema, savedSettings } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { readSavedSetting, useSavedSetting, watchSavedSettings } from "../saved-settings/store";
import type { DesktopZoom } from "../desktop";
import { ownKept } from "../saved-settings";
import { showsDark, subscribeSystem, systemDark } from "./scheme";
import {
  applyColours,
  chosen,
  derive,
  markColour,
  presets,
  terminalColours,
  syntaxKinds,
  type Syntax,
  type ColourTheme,
} from "./colours";
import { followWindowZoom, windowZooms, zoomWindow } from "./zoom";

export const modes = savedSettings.theme.values;
export const fontPresets = savedSettings.font.values;
export const codeFonts = savedSettings.codeFont.values;

export type Mode = (typeof modes)[number];
export type FontPreset = (typeof fontPresets)[number];
export type CodeFont = (typeof codeFonts)[number];

export interface Appearance {
  mode: Mode;
  font: FontPreset;
  /** The zoom of the whole interface, in per cent. */
  zoom: number;
  /** The size of message text in pixels, before the zoom. */
  messageSize: number;
  /** The size of code in pixels, before the zoom. */
  codeSize: number;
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

export const codeFontLabels: Record<CodeFont, string> = {
  match: "Same as the font",
  "geist-mono": "Geist Mono",
  "jetbrains-mono": "JetBrains Mono",
  system: "System",
};

const themePrefix = "colourTheme/";

function savedSyntax(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const entries = value as Record<string, unknown>;
  const syntax: Syntax = {};
  for (const kind of syntaxKinds) {
    const colour = entries[kind];
    if (typeof colour === "string" && /^#[a-f0-9]{6}$/i.test(colour)) syntax[kind] = colour;
  }
  if (typeof entries.italicComments === "boolean") syntax.italicComments = entries.italicComments;
  if (Object.keys(syntax).length) return syntax;
}

export function customThemes() {
  const own = new Map<string, ColourTheme>();
  for (const key of ownKept.names()) {
    if (!key.startsWith(themePrefix) || key.includes("/", themePrefix.length)) continue;
    const theme = colourThemeSchema.safeParse(ownKept.get(key)?.value);
    if (!theme.success) continue;
    const terminal = ownKept.get(key + "/terminal")?.value;
    const item: ColourTheme = theme.data;
    const selection = ownKept.get(key + "/selection")?.value;
    if (typeof selection === "string" && /^#[\da-f]{6}$/i.test(selection))
      item.selection = selection;
    if (
      Array.isArray(terminal) &&
      terminal.length === 16 &&
      terminal.every(
        (entry: unknown) =>
          entry === null || (typeof entry === "string" && /^#[a-f0-9]{6}$/i.test(entry)),
      )
    )
      item.terminal = terminal;
    const syntax = savedSyntax(ownKept.get(key + "/syntax")?.value);
    if (syntax) item.syntax = syntax;
    own.set(key.slice(themePrefix.length), item);
  }
  return own;
}

export function saveCustomTheme(id: string, theme: ColourTheme | null) {
  const key = themePrefix + id;
  const { terminal, selection, syntax, ...base } = theme ?? {};
  if (selection || ownKept.get(key + "/selection"))
    ownKept.change(key + "/selection", selection ?? null);
  if (syntax || ownKept.get(key + "/syntax")) ownKept.change(key + "/syntax", syntax ?? null);
  if (terminal || ownKept.get(key + "/terminal"))
    ownKept.change(key + "/terminal", terminal ?? null);
  ownKept.change(key, theme ? base : null);
}

function readAppearance(): Appearance {
  return {
    mode: readSavedSetting("theme"),
    font: readSavedSetting("font"),
    zoom: readSavedSetting("interfaceSize"),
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
  applyColours(root, selectedThemes(), readSavedSetting("changes.colours"));
  root.dataset.font = appearance.font;
  root.style.setProperty("--ui-scale", windowZooms() ? "1" : String(appearance.zoom / 100));
  root.style.setProperty("--message-size", `${appearance.messageSize}px`);
  root.style.setProperty("--code-size", `${appearance.codeSize}px`);
  root.dataset.codeFont = appearance.codeFont;
}

function applyPanelMovement() {
  const duration = readSavedSetting("panels.duration");
  document.documentElement.style.setProperty("--motion-panel", `${duration}ms`);
}

let preview: ColourTheme | undefined;

function selectedThemes() {
  const themes = {
    light: readSavedSetting("theme.light"),
    dark: readSavedSetting("theme.dark"),
    own: customThemes(),
  };
  if (preview) {
    themes[preview.scheme] = "/preview";
    themes.own.set("/preview", preview);
  }
  return themes;
}

/** `colour` as a mark in it is drawn in the light and in the dark theme now chosen. */
export function useMarkColour(): (colour: string) => string {
  useAppearance();
  return (colour) => markColour(colour, themes);
}

export function terminalTheme() {
  const scheme = showsDark(current.mode, systemDark()) ? "dark" : "light";
  const theme = chosen(selectedThemes(), scheme);
  const applied = theme === presets[scheme][0] ? theme : derive(theme).adjusted;
  return terminalColours(applied);
}

let current = readAppearance();
let themes = selectedThemes();
let stopWatching: (() => void) | undefined;
const listeners = new Set<() => void>();

function refresh() {
  zoomWindow(readSavedSetting("interfaceSize"));
  display();
}

export function previewTheme(theme?: ColourTheme) {
  preview = theme;
  display();
}

function display() {
  current = readAppearance();
  if (preview) current.mode = preview.scheme;
  themes = selectedThemes();
  applyAppearance(current);
  for (const listener of listeners) listener();
}

/**
 * Applies the saved appearance and follows its changes. Call it once, before the first render.
 * With a window that zooms, the zoom is the window's own.
 */
export function initAppearance(window?: DesktopZoom) {
  stopWatching?.();
  const stopZoom = followWindowZoom(window);
  const stopSettings = watchSavedSettings(
    [
      "theme",
      "theme.light",
      "theme.dark",
      "colourTheme",
      "changes.colours",
      "font",
      "interfaceSize",
      "messageTextSize",
      "codeTextSize",
      "codeFont",
    ],
    refresh,
  );
  const stopMovement = watchSavedSettings(["panels.duration"], applyPanelMovement);
  stopWatching = () => {
    stopZoom();
    stopSettings();
    stopMovement();
  };
  applyPanelMovement();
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

/** Follows the colour scheme on screen, including changes of the system's scheme. */
export function useShowsDark(): boolean {
  useAppearance();
  const [mode] = useSavedSetting("theme");
  const systemIsDark = useSyncExternalStore(subscribeSystem, systemDark, () => false);
  return showsDark(preview?.scheme ?? mode, systemIsDark);
}
