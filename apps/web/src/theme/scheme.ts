import { useSyncExternalStore } from "react";
import { useSavedSetting, writeSavedSetting } from "../saved-settings/store";
import type { Mode } from "./appearance";

const darkQuery = "(prefers-color-scheme: dark)";

function systemQuery(): MediaQueryList | undefined {
  return typeof globalThis.matchMedia === "function" ? globalThis.matchMedia(darkQuery) : undefined;
}

export function systemDark() {
  return systemQuery()?.matches ?? false;
}

export function subscribeSystem(listener: () => void) {
  const query = systemQuery();
  query?.addEventListener("change", listener);
  return () => query?.removeEventListener("change", listener);
}

export function showsDark(mode: Mode, systemIsDark: boolean) {
  return mode === "dark" || (mode === "system" && systemIsDark);
}

/** Follows the colour scheme on screen, including changes of the system's scheme. */
export function useShowsDark(): boolean {
  const [mode] = useSavedSetting("theme");
  const systemIsDark = useSyncExternalStore(subscribeSystem, systemDark, () => false);
  return showsDark(mode, systemIsDark);
}

/** Switches to the opposite of what is on screen, as a fixed Light or Dark mode. */
export function switchShownScheme(dark: boolean) {
  writeSavedSetting("theme", dark ? "light" : "dark");
}
