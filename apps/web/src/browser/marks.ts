import { useSyncExternalStore } from "react";
import type { BrowserPreview } from "@whaleshark/protocol";
import type { PageElement } from "./desktop";

export interface BrowserMark {
  frame: string;
  address: string;
  size: BrowserPreview["size"] | undefined;
  place: { x: number; y: number };
  element: PageElement;
  comment: string;
  adding: boolean;
}

const marks = new Map<string, BrowserMark>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function dropBrowserMark(session: string) {
  if (marks.delete(session)) for (const listener of listeners) listener();
}

export function dropMissingBrowserMarks(exists: (session: string) => boolean) {
  for (const id of marks.keys()) if (!exists(id)) dropBrowserMark(id);
}

export function useBrowserMark(session: string) {
  const mark = useSyncExternalStore(subscribe, () => marks.get(session));
  function save(next: BrowserMark | undefined, expected = mark) {
    if (marks.get(session) !== expected) return;
    if (!next) return dropBrowserMark(session);
    marks.set(session, next);
    for (const listener of listeners) listener();
  }
  return { mark, save };
}
