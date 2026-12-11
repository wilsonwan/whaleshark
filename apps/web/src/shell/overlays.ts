import { useSyncExternalStore } from "react";

/*
  The layers that open over the window: the command palette and the settings window.
  At most one is open. Each remembers the element that had focus before it opened, so
  focus goes back there when it closes, even when the palette hands over to settings.
*/

export type SettingsPage = "general" | "shortcuts" | "connections" | "projects";

export interface Overlays {
  palette: boolean;
  /** The settings page shown, or null when the settings window is closed. */
  settings: SettingsPage | null;
}

let current: Overlays = { palette: false, settings: null };
let returnFocus: HTMLElement | null = null;
/**
  Where focus goes when the palette closes, in place of where it was before it opened. It holds
  for that one close only: opening a layer again clears it.
*/
let focusNext: (() => HTMLElement | null) | null = null;
const listeners = new Set<() => void>();

function publish(next: Overlays) {
  current = next;
  for (const listener of listeners) listener();
}

function focused(): HTMLElement | null {
  const active = globalThis.document?.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
}

export function getOverlays(): Overlays {
  return current;
}

export function subscribeOverlays(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOverlays(): Overlays {
  return useSyncExternalStore(subscribeOverlays, getOverlays, getOverlays);
}

/** True while the palette or the settings window is open. */
export function overlayOpen() {
  return current.palette || current.settings !== null;
}

export function openPalette() {
  if (overlayOpen()) return;
  returnFocus = focused();
  focusNext = null;
  publish({ palette: true, settings: null });
}

/** Closes the palette. With `focus`, focus goes where it points, not back where it was. */
export function closePalette({ focus }: { focus?: () => HTMLElement | null } = {}) {
  if (!current.palette) return;
  if (focus) focusNext = focus;
  publish({ ...current, palette: false });
}

/** Opens settings on a page. Opened from the palette, it closes the palette first. */
export function openSettings(page: SettingsPage) {
  if (!current.palette && current.settings === null) {
    returnFocus = focused();
    focusNext = null;
  }
  publish({ palette: false, settings: page });
}

export function showSettingsPage(page: SettingsPage) {
  if (current.settings !== null && current.settings !== page)
    publish({ ...current, settings: page });
}

export function closeSettings() {
  if (current.settings !== null) publish({ ...current, settings: null });
}

/**
  Where focus goes when a layer closes: the element focused before it opened, while it is
  still in the document. None while another layer takes over.
*/
export function focusAfterClose(): HTMLElement | boolean {
  if (overlayOpen()) return false;
  if (focusNext) return focusNext() ?? false;
  return returnFocus?.isConnected ? returnFocus : true;
}

/** For tests: closes every layer. */
export function resetOverlays() {
  returnFocus = null;
  focusNext = null;
  publish({ palette: false, settings: null });
}
