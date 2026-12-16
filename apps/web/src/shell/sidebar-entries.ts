import { useSyncExternalStore } from "react";

const ids = ["forge", "bots", "automations"] as const;
export type SidebarEntryId = (typeof ids)[number];

export interface SidebarEntry {
  id: SidebarEntryId;
  shown: boolean;
}

export const sidebarEntriesKey = "whaleshark.sidebarEntries";

/** Reads a stored value. An entry it does not name is shown, after the ones it names. */
export function parseSidebarEntries(raw: string | null): readonly SidebarEntry[] {
  const entries = new Map<SidebarEntryId, SidebarEntry>();
  let stored: unknown;
  try {
    stored = JSON.parse(raw ?? "null");
  } catch {
    stored = null;
  }
  for (const value of Array.isArray(stored) ? (stored as unknown[]) : []) {
    if (typeof value !== "object" || value === null || !("id" in value)) continue;
    const id = ids.find((known) => known === value.id);
    if (id && !entries.has(id))
      entries.set(id, { id, shown: !("shown" in value) || value.shown !== false });
  }
  for (const id of ids) if (!entries.has(id)) entries.set(id, { id, shown: true });
  return [...entries.values()];
}

const listeners = new Set<() => void>();
let heldRaw: string | null | undefined;
let held = parseSidebarEntries(null);

function read() {
  let raw: string | null;
  try {
    raw = localStorage.getItem(sidebarEntriesKey);
  } catch {
    return held;
  }
  if (raw !== heldRaw) {
    heldRaw = raw;
    held = parseSidebarEntries(raw);
  }
  return held;
}

function write(next: readonly SidebarEntry[]) {
  try {
    localStorage.setItem(sidebarEntriesKey, JSON.stringify(next));
  } catch {
    held = next;
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSidebarEntries() {
  return useSyncExternalStore(subscribe, read);
}

export function showSidebarEntry(id: SidebarEntryId, shown: boolean) {
  write(read().map((entry) => (entry.id === id ? { id, shown } : entry)));
}

export function moveSidebarEntry(id: SidebarEntryId, by: -1 | 1) {
  const next = [...read()];
  const from = next.findIndex((entry) => entry.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= next.length) return;
  next.splice(to, 0, ...next.splice(from, 1));
  write(next);
}
