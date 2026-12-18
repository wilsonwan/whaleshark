import { useSyncExternalStore } from "react";

export const detailBlocks = ["plan", "context", "where", "started", "linked"] as const;
export type DetailBlock = (typeof detailBlocks)[number];

const storageKey = "whaleshark.detailsHidden";
const listeners = new Set<() => void>();
let fallback: ReadonlySet<DetailBlock> = new Set();
let cached: { text: string | null; set: ReadonlySet<DetailBlock> } | null = null;

function read(): ReadonlySet<DetailBlock> {
  let text: string | null;
  try {
    text = localStorage.getItem(storageKey);
  } catch {
    return fallback;
  }
  if (cached?.text === text) return cached.set;
  let set: ReadonlySet<DetailBlock> = new Set();
  try {
    const parsed: unknown = text === null ? [] : JSON.parse(text);
    if (Array.isArray(parsed))
      set = new Set(detailBlocks.filter((block) => parsed.includes(block)));
  } catch {
    set = new Set();
  }
  cached = { text, set };
  return set;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The blocks hidden from Details, kept in this browser. */
export function useHiddenBlocks(): ReadonlySet<DetailBlock> {
  return useSyncExternalStore(subscribe, read, read);
}

export function hideBlock(block: DetailBlock, hide: boolean) {
  const next = new Set(read());
  if (hide) next.add(block);
  else next.delete(block);
  const list = detailBlocks.filter((entry) => next.has(entry));
  try {
    localStorage.setItem(storageKey, JSON.stringify(list));
  } catch {
    fallback = new Set(list);
  }
  for (const listener of listeners) listener();
}
