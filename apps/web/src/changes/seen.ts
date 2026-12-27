import { useCallback, useSyncExternalStore } from "react";
import type { Hunk } from "../diff";

const storageKey = "whaleshark.seen-changes";
/** The sessions whose seen files are stored. Those marked longest ago go first. */
export const mostStoredSessions = 50;

interface Mark {
  stamp: string;
  verified: boolean;
}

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

function store(others: Record<string, Marks>, session: string, marks: Marks) {
  const kept = Object.entries(others).slice(-(mostStoredSessions - 1));
  const isEmpty = Object.keys(marks).length === 0;
  const next = Object.fromEntries(isEmpty ? kept : [...kept, [session, marks]]);
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

/** The files of a session's changes that the person has seen, each as it was then. */
export class SeenFiles {
  #marks = new Map<string, Mark>();
  #pending = new Map<string, { stamp: string | undefined; before: string | undefined }>();
  #listeners = new Set<() => void>();
  #session: string;

  constructor(session: string) {
    this.#session = session;
    this.#replace(stored()[session] ?? {});
  }

  subscribe = (listener: () => void) => {
    if (!this.#listeners.size) {
      window.addEventListener("storage", this.#refresh);
      this.#refresh();
    }
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
      if (!this.#listeners.size) window.removeEventListener("storage", this.#refresh);
    };
  };

  #refresh = (event?: StorageEvent) => {
    if (event?.key != null && event.key !== storageKey) return;
    this.#replace(this.#merged(stored()[this.#session] ?? {}));
  };

  snapshot(key: string) {
    return this.#marks.get(key);
  }

  verifiedMark(key: string) {
    const mark = this.snapshot(key);
    return mark?.verified ? mark.stamp : undefined;
  }

  unverified(key: string) {
    const stamp = this.verifiedMark(key);
    if (!stamp) return;
    this.#marks.set(key, { stamp, verified: false });
    for (const listener of this.#listeners) listener();
  }

  verify(key: string, view: string, stamp: (() => string) | null) {
    const mark = this.snapshot(key);
    if (!mark?.stamp.startsWith(view)) return;
    if (!stamp || mark.stamp !== view + stamp()) {
      if (mark.verified) this.forget(key);
    } else if (!mark.verified) {
      this.#marks.set(key, { ...mark, verified: true });
      for (const listener of this.#listeners) listener();
    }
  }

  mark(key: string, stamp: string) {
    this.#change(key, stamp);
  }

  forget(key: string) {
    this.#change(key, undefined);
  }

  #merged(latest: Marks) {
    const marks = { ...latest };
    for (const [key, { stamp, before }] of this.#pending) {
      if (stamp !== undefined) marks[key] = stamp;
      else if (latest[key] === before) delete marks[key];
    }
    return marks;
  }

  #change(key: string, stamp: string | undefined) {
    const { [this.#session]: latest = {}, ...others } = stored();
    const prior = this.#pending.get(key);
    const before = prior ? prior.before : this.snapshot(key)?.stamp;
    this.#pending.set(key, { stamp, before });
    const marks = this.#merged(latest);
    if (store(others, this.#session, marks)) this.#pending.clear();
    this.#replace(marks, stamp === undefined ? undefined : key);
  }

  #replace(marks: Marks, verified?: string) {
    const next = new Map<string, Mark>();
    for (const [key, stamp] of Object.entries(marks)) {
      const prior = this.snapshot(key);
      if (key === verified) next.set(key, { stamp, verified: true });
      else next.set(key, prior?.stamp === stamp ? prior : { stamp, verified: false });
    }
    this.#marks = next;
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

export function useMark(seen: SeenFiles, key: string) {
  const read = useCallback(() => seen.snapshot(key), [seen, key]);
  return useSyncExternalStore(seen.subscribe, read, read);
}
