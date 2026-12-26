import { hideKeys } from "@whaleshark/protocol";
import { useCallback, useSyncExternalStore } from "react";
import { withExcerpts } from "../composer";
import { placed, type Hunk } from "../diff";

export interface LinePlace {
  side: "old" | "new";
  /** Null when the change does not say where in the file it is. */
  line: number | null;
  /** The line itself. */
  code: string;
  /** The change, hunk and row it was written at, which only tells equal lines apart. */
  at: string;
}

export interface LineComment extends LinePlace {
  id: number;
  path: string;
  text: string;
}

/** The comment being written. `id` names the waiting one that it changes. */
export interface OpenComment extends LinePlace {
  path: string;
  text: string;
  id?: number;
}

export interface FileComments {
  waiting: readonly LineComment[];
  open: OpenComment | null;
}

const none: FileComments = { waiting: [], open: null };
const storageKey = "whaleshark.comments";
const mostCachedSessions = 50;
const longestQuotedLine = 400;

const byPlace = (a: LineComment, b: LineComment) =>
  a.path === b.path ? (a.line ?? 0) - (b.line ?? 0) : a.path < b.path ? -1 : 1;

const lineName = ({ side, line }: LinePlace) =>
  `${side === "old" ? "removed " : ""}line${line === null ? "" : ` ${line}`}`;

export const placeName = (comment: LineComment) => `${comment.path}, ${lineName(comment)}`;

/** What the agent gets: each comment with its file, its line and what stands on that line. */
export function commentsMessage(comments: readonly LineComment[]): string {
  return comments
    .toSorted(byPlace)
    .map((comment) => {
      const code = comment.code.trim();
      const line = Array.from(code);
      const cut = line.length > longestQuotedLine;
      const quote = cut ? line.slice(0, longestQuotedLine).join("") + "…" : code;
      const source = placeName(comment);
      const excerpts = quote ? [{ kind: "quote" as const, source, text: quote }] : [];
      return `${source}\n${withExcerpts(excerpts, comment.text)}`;
    })
    .join("\n\n");
}

const same = (a: LinePlace, b: LinePlace) =>
  a.side === b.side && a.line === b.line && a.code === b.code;

export const placeKey = (change: number, hunk: number, row: number) => `${change}:${hunk}:${row}`;

function* placesOf(changes: readonly (readonly Hunk[])[]): Generator<LinePlace> {
  for (const [change, hunks] of changes.entries())
    for (const [index, hunk] of hunks.entries()) {
      let old = hunk.oldStart;
      let next = hunk.newStart;
      const known = placed(hunk);
      for (const [row, { kind, text }] of hunk.lines.entries()) {
        const oldLine = kind === "added" ? 0 : old++;
        const newLine = kind === "removed" ? 0 : next++;
        yield {
          side: kind === "removed" ? "old" : "new",
          line: known ? (kind === "removed" ? oldLine : newLine) : null,
          code: text,
          at: placeKey(change, index, row),
        };
      }
    }
}

/**
 * Where each comment stands in the changes of its file, by the comment's own `at` when its line is
 * still there, and otherwise at the last line that is the same. One whose line is gone has none.
 */
export function placeComments<Comment extends LinePlace>(
  comments: readonly Comment[],
  changes: readonly (readonly Hunk[])[],
): Map<string, Comment[]> {
  const found = new Map<Comment, string>();
  if (comments.length)
    for (const place of placesOf(changes))
      for (const comment of comments)
        if (same(comment, place) && found.get(comment) !== comment.at) found.set(comment, place.at);
  const byRow = new Map<string, Comment[]>();
  for (const comment of comments) {
    const at = found.get(comment);
    if (at !== undefined) byRow.set(at, [...(byRow.get(at) ?? []), comment]);
  }
  return byRow;
}

type Stored = Record<string, LineComment[]>;

function isComment(value: unknown): value is LineComment {
  const row = value as LineComment | null;
  return (
    typeof row === "object" &&
    row !== null &&
    typeof row.id === "number" &&
    (row.side === "old" || row.side === "new") &&
    (row.line === null || typeof row.line === "number") &&
    [row.path, row.code, row.text, row.at].every((text) => typeof text === "string")
  );
}

function stored(): Stored {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    if (typeof value !== "object" || value === null) return {};
    return Object.fromEntries(
      Object.entries(value).map(([session, rows]) => [
        session,
        Array.isArray(rows) ? rows.filter(isComment) : [],
      ]),
    );
  } catch {
    return {};
  }
}

function store(session: string, comments: readonly LineComment[]) {
  const { [session]: _, ...others } = stored();
  const masked = comments.map((comment) => ({
    ...comment,
    code: hideKeys(comment.code),
    text: hideKeys(comment.text),
  }));
  const next = comments.length ? { ...others, [session]: masked } : others;
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

/** The comments on a session's changes that wait to be sent, stored with every key masked. */
export class SessionComments {
  #saved = true;
  #waiting: readonly LineComment[];
  #open: OpenComment | null = null;
  #removed: LineComment | null = null;
  #files = new Map<string, FileComments>();
  #listeners = new Set<() => void>();
  #session: string;

  constructor(session: string) {
    this.#session = session;
    this.#waiting = stored()[session] ?? [];
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  waiting = () => this.#waiting;
  saved = () => this.#saved;
  removed = () => this.#removed;

  canReload() {
    return this.#saved && !this.#open && !this.#removed && this.#listeners.size === 0;
  }

  file(path: string): FileComments {
    const known = this.#files.get(path);
    if (known) return known;
    const waiting = this.#waiting.filter((comment) => comment.path === path);
    const open = this.#open?.path === path ? this.#open : null;
    const file = waiting.length || open ? { waiting, open } : none;
    this.#files.set(path, file);
    return file;
  }

  open(path: string, place: LinePlace) {
    this.#keepWritten();
    this.#open = { ...place, path, text: "" };
    this.#announce();
  }

  edit(comment: LineComment) {
    this.#keepWritten();
    this.#open = { ...comment };
    this.#announce();
  }

  /** Notes what is typed, so that the field has it again after its page was left. */
  write(text: string) {
    if (this.#open) this.#open.text = text;
  }

  close() {
    this.#open = null;
    this.#announce();
  }

  /** Lets the written comment wait. An emptied one is removed. */
  save() {
    this.#keepWritten();
    this.#announce();
  }

  remove(comment: LineComment) {
    if (this.#open?.id === comment.id) this.#open = null;
    this.#waiting = this.#waiting.filter((other) => other.id !== comment.id);
    this.#removed = comment;
    this.persist();
  }

  undoRemove() {
    if (!this.#removed) return;
    this.#waiting = [...this.#waiting, this.#removed];
    this.#removed = null;
    this.persist();
  }

  forgetRemoved() {
    if (!this.#removed) return;
    this.#removed = null;
    this.#announce();
  }

  sent(comments: readonly LineComment[]) {
    this.#waiting = this.#waiting.filter((comment) => !comments.includes(comment));
    this.#removed = null;
    this.persist();
  }

  #keepWritten() {
    const written = this.#open;
    if (!written) return;
    this.#open = null;
    const text = written.text.trim();
    const { id, ...place } = written;
    const before = this.#waiting.find((comment) => comment.id === id);
    if (!text) {
      if (before) this.remove(before);
      return;
    }
    if (before) {
      if (before.text === text) return;
      const changed = { ...before, text };
      this.#waiting = this.#waiting.map((comment) => (comment === before ? changed : comment));
    } else {
      const last = Math.max(0, ...this.#waiting.map((comment) => comment.id));
      this.#waiting = [...this.#waiting, { ...place, id: last + 1, text }];
    }
    this.#removed = null;
    this.persist();
  }

  persist() {
    this.#saved = store(this.#session, this.#waiting);
    this.#announce();
  }

  #announce() {
    this.#files.clear();
    for (const listener of this.#listeners) listener();
  }
}

const sessions = new Map<string, SessionComments>();

export function commentsOf(session: string): SessionComments {
  const comments = sessions.get(session) ?? new SessionComments(session);
  sessions.delete(session);
  for (const [id, cached] of sessions) {
    if (sessions.size < mostCachedSessions) break;
    if (cached.canReload()) sessions.delete(id);
  }
  sessions.set(session, comments);
  return comments;
}

export function resetComments() {
  sessions.clear();
}

export function useFileComments(comments: SessionComments, path: string): FileComments {
  const read = useCallback(() => comments.file(path), [comments, path]);
  return useSyncExternalStore(comments.subscribe, read, read);
}
