import { useSyncExternalStore } from "react";
import type { BrowserMark } from "./page-note";

const marks = new Map<string, ReadonlyMap<string | undefined, BrowserMark>>();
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

export function pendingMarks(session: string) {
  return [...(marks.get(session) ?? [])].flatMap(([page, mark]) => {
    const text = mark.comment.read().text.trim();
    if (!text || mark.adding) return [];
    return [
      {
        mark,
        text,
        finish() {
          const current = marks.get(session);
          if (current?.get(page) !== mark || mark.comment.read().text.trim() !== text) return;
          const next = new Map(current);
          next.delete(page);
          if (next.size) marks.set(session, next);
          else marks.delete(session);
          changed();
        },
      },
    ];
  });
}

export function useBrowserMarks(session: string) {
  return useSyncExternalStore(subscribe, () => marks.get(session));
}

export function dropMissingBrowserMarks(exists: (session: string) => boolean) {
  const before = marks.size;
  for (const id of marks.keys()) if (!exists(id)) marks.delete(id);
  if (marks.size !== before) changed();
}

export function useBrowserMark(session: string, page?: string) {
  const mark = useBrowserMarks(session)?.get(page);
  function save(next: BrowserMark | undefined, expected = mark) {
    const current = marks.get(session);
    if (current?.get(page) !== expected) return false;
    const pages = new Map(current);
    if (next) pages.set(page, next);
    else if (!pages.delete(page)) return false;
    if (pages.size) marks.set(session, pages);
    else marks.delete(session);
    changed();
    return true;
  }
  return { mark, save };
}
