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

const marks = new Map<string, Map<string | undefined, BrowserMark>>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function changed() {
  for (const listener of listeners) listener();
}

export function dropBrowserMark(session: string, page?: string) {
  const pages = marks.get(session);
  if (!pages?.delete(page)) return;
  if (!pages.size) marks.delete(session);
  changed();
}

export function dropMissingBrowserMarks(exists: (session: string) => boolean) {
  const before = marks.size;
  for (const id of marks.keys()) if (!exists(id)) marks.delete(id);
  if (marks.size !== before) changed();
}

export function useBrowserMark(session: string, page?: string) {
  const current = () => marks.get(session)?.get(page);
  const mark = useSyncExternalStore(subscribe, current);
  function save(next: BrowserMark | undefined, expected = mark) {
    if (current() !== expected) return;
    if (!next) return dropBrowserMark(session, page);
    const pages = marks.get(session) ?? new Map<string | undefined, BrowserMark>();
    pages.set(page, next);
    marks.set(session, pages);
    changed();
  }
  return { mark, save };
}
