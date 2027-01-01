import { writeSavedSetting } from "../saved-settings/store";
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

/** Switches to the opposite of what is on screen, as a fixed Light or Dark mode. */
export function switchShownScheme(dark: boolean) {
  writeSavedSetting("theme", dark ? "light" : "dark");
}
