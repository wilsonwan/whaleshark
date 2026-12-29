import { useSyncExternalStore } from "react";

export type ProjectSettingsSection =
  | "general"
  | "notifications"
  | "memory"
  | "places"
  | "usage"
  | "advanced";

export interface ProjectPlace {
  machine: string;
  id: string;
}

export interface ProjectSettingsPlace {
  section?: ProjectSettingsSection;
  /** The text, or the choice of a folder, that is scrolled to and gets the focus. */
  part?: "rules" | "goal" | "folders";
}

export interface OpenedSettings {
  place: ProjectPlace;
  at: ProjectSettingsPlace;
  /** What gets the focus back. */
  opener: (() => HTMLElement | null) | undefined;
}

let opened: OpenedSettings | undefined;
const listeners = new Set<() => void>();

function set(next: OpenedSettings | undefined) {
  opened = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Opens the settings of a project over whatever is on the screen, at General when nothing is said. */
export function openProjectSettings(
  { machine, id }: ProjectPlace,
  at: ProjectSettingsPlace = {},
  opener?: () => HTMLElement | null,
) {
  set({ place: { machine, id }, at, opener });
}
export const closeProjectSettings = () => set(undefined);
export const useOpenedSettings = () => useSyncExternalStore(subscribe, () => opened);
