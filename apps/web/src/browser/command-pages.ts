import { useSyncExternalStore } from "react";
import type { FolderCommand, Terminal } from "@whaleshark/protocol";

/** A start of a command that has a page, from this window. */
export interface PageStart {
  command: FolderCommand;
  address: URL;
  terminal: Terminal;
  since: number;
}

export type Destination = URL | number;

type PageState =
  | { kind: "waiting" }
  | { kind: "opening"; destination: Destination }
  | { kind: "failed"; destination: Destination }
  | { kind: "ended"; terminal: Terminal };

interface CommandPage {
  start: PageStart;
  state: PageState;
}

const pages = new Map<string, CommandPage>();
const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Takes the place of what is said about an earlier start in the session. */
export function beginCommandPage(session: string, start: Omit<PageStart, "since">) {
  pages.set(session, { start: { ...start, since: Date.now() }, state: { kind: "waiting" } });
  changed();
}

/** Undefined once another start took the place of this one, or nothing is said about it any more. */
export function stateOfStart(session: string, start: PageStart) {
  const page = pages.get(session);
  return page?.start === start ? page.state : undefined;
}

export function changeCommandPage(session: string, start: PageStart, state: PageState) {
  if (!stateOfStart(session, start)) return;
  pages.set(session, { start, state });
  changed();
}

/** With `start`, only while that one is still the last. */
export function endCommandPage(session: string, start?: PageStart) {
  if (start && !stateOfStart(session, start)) return;
  if (pages.delete(session)) changed();
}

export function endCommandPages() {
  pages.clear();
  changed();
}

export function useCommandPage(session: string) {
  return useSyncExternalStore(subscribe, () => pages.get(session));
}
