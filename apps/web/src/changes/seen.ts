import { useCallback, useSyncExternalStore } from "react";
import type { Hunk } from "../diff";

const storageKey = "whaleshark.seen-changes";
/** The sessions whose seen files are stored. Those marked longest ago go first. */
export const mostStoredSessions = 50;

type Marks = Readonly<Record<string, string>>;

const hashes = new WeakMap<Hunk, number>();

function hashOf(hunk: Hunk): number {
  const known = hashes.get(hunk);
  if (known !== undefined) return known;
  let hash = 7;
  const add = (text: string) => {
    for (let at = 0; at < text.length; at++) hash = (Math.imul(hash, 31) + text.charCodeAt(at)) | 0;
  };
  for (const { kind, text } of hunk.lines) add(`${kind}\n${text}\n`);
  hashes.set(hunk, hash);
  return hash;
}

/**
 * Names what a file shows. It stays the same when lines above a change move it, and is another
 * once a changed line is.
 */
export const stampOf = (hunks: readonly Hunk[], more: string | number = 0) =>
  `${hunks.map(hashOf).join(" ")} ${more}`;

function stored(): Record<string, Marks> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    if (typeof value !== "object" || value === null) return {};
    return Object.fromEntries(
      Object.entries(value).map(([session, marks]: [string, unknown]) => [
        session,
        Object.fromEntries(
          Object.entries(marks ?? {}).filter(([, stamp]) => typeof stamp === "string"),
        ),
      ]),
    );
  } catch {
    return {};
  }
}

function store(session: string, marks: Marks) {
  const { [session]: _, ...others } = stored();
  const kept = Object.entries(others).slice(-(mostStoredSessions - 1));
  const isEmpty = Object.keys(marks).length === 0;
  const next = Object.fromEntries(isEmpty ? kept : [...kept, [session, marks]]);
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    return;
  }
}

/** The files of a session's changes that the person has seen, each as it was then. */
export class SeenFiles {
  #marks: Marks;
  #listeners = new Set<() => void>();
  #session: string;

  constructor(session: string) {
    this.#session = session;
    this.#marks = stored()[session] ?? {};
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  marks = () => this.#marks;

  mark(key: string, stamp: string) {
    this.#change({ ...this.#marks, [key]: stamp });
  }

  /** Forgets files that are not seen any more. */
  forget(key: string) {
    if (!(key in this.#marks)) return;
    const { [key]: _, ...others } = this.#marks;
    this.#change(others);
  }

  #change(marks: Marks) {
    this.#marks = marks;
    store(this.#session, marks);
    for (const listener of this.#listeners) listener();
  }
}

const sessions = new Map<string, SeenFiles>();

export function seenFilesOf(session: string): SeenFiles {
  let seen = sessions.get(session);
  if (!seen) {
    seen = new SeenFiles(session);
    sessions.set(session, seen);
  }
  return seen;
}

export function resetSeenFiles() {
  sessions.clear();
}

/** The stamp the file was marked with, or undefined while it is not marked. */
export function useMark(seen: SeenFiles, key: string): string | undefined {
  const read = useCallback(() => seen.marks()[key], [seen, key]);
  return useSyncExternalStore(seen.subscribe, read, read);
}
