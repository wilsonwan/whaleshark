import { useSyncExternalStore } from "react";
import { setAppearance, useAppearance, type Mode } from "./appearance";

const darkQuery = "(prefers-color-scheme: dark)";

function systemQuery(): MediaQueryList | undefined {
  return typeof globalThis.matchMedia === "function" ? globalThis.matchMedia(darkQuery) : undefined;
}

function systemDark() {
  return systemQuery()?.matches ?? false;
}

function subscribeSystem(listener: () => void) {
  const query = systemQuery();
  query?.addEventListener("change", listener);
  return () => query?.removeEventListener("change", listener);
}

/** Whether the app shows dark now: from Dark mode, or from System mode on a dark system. */
export function showsDark(mode: Mode, systemIsDark: boolean) {
  return mode === "dark" || (mode === "system" && systemIsDark);
}

/** Follows the colour scheme on screen, including changes of the system's scheme. */
export function useShowsDark(): boolean {
  const { mode } = useAppearance();
  const systemIsDark = useSyncExternalStore(subscribeSystem, systemDark, () => false);
  return showsDark(mode, systemIsDark);
}

/** Switches to the opposite of what is on screen, as a fixed Light or Dark mode. */
export function switchShownScheme(dark: boolean) {
  setAppearance({ mode: dark ? "light" : "dark" });
}
