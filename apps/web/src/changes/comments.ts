import { ReviewReply } from "../sessions";
import { hideKeys } from "@whaleshark/protocol";
import { useCallback, useSyncExternalStore } from "react";
import { withExcerpts } from "../composer";
import { placed, type Hunk } from "../diff";

export type Section = "staged" | "unstaged";

export interface LinePlace {
  section?: Section;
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

type Sections = Partial<Record<Section, readonly Hunk[]>>;

export interface FileComments {
  sections?: Sections;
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

function merge(
  latest: readonly LineComment[],
  before: readonly LineComment[],
  waiting: readonly LineComment[],
) {
  const merged = new Map(latest.map((row) => [row.id, row]));
  const local = new Map(waiting.map((row) => [row.id, row]));
  for (const row of before) {
    const current = merged.get(row.id);
    const edited = local.get(row.id);
    const unchanged = current?.text === hideKeys(row.text);
    if (edited && (edited !== row || unchanged)) merged.set(row.id, edited);
    else if (!edited && unchanged) merged.delete(row.id);
    local.delete(row.id);
  }
  for (const row of local.values()) if (!merged.has(row.id)) merged.set(row.id, row);
  return [...merged.values()];
}

function store(session: string, before: readonly LineComment[], waiting: readonly LineComment[]) {
  const { [session]: latest = [], ...others } = stored();
  const comments = merge(latest, before, waiting);
  const masked = comments.map((comment) => ({
    ...comment,
    code: hideKeys(comment.code),
    text: hideKeys(comment.text),
  }));
  const next = comments.length ? { ...others, [session]: masked } : others;
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
    return comments;
  } catch {
    return null;
  }
}

/** The comments on a session's changes that wait to be sent, stored with every key masked. */
export class SessionComments {
  readonly reply = new ReviewReply();
  #saved = true;
  #baseline: readonly LineComment[];
  #waiting: readonly LineComment[];
  #inline: OpenComment | null = null;
  #open: OpenComment | null = null;
  #removed: LineComment | null = null;
  #sections = new Map<string, Sections>();
  #files = new Map<string, FileComments>();
  #listeners = new Set<() => void>();
  #session: string;

  constructor(session: string) {
    this.#session = session;
    this.#waiting = stored()[session] ?? [];
    this.#baseline = this.#waiting;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  waiting = () => this.#waiting;
  draft = () => this.#open;
  detached = () => (this.#inline === this.#open ? null : this.#open);

  showEditor(open: OpenComment) {
    this.#inline = open;
    this.#announce();
    return () => {
      this.#inline = null;
      this.#announce();
    };
  }
  saved = () => this.#saved;
  removed = () => this.#removed;

  canReload() {
    return this.#saved && !this.#open && !this.#removed && this.#listeners.size === 0;
  }

  showSection(path: string, section: Section, hunks: readonly Hunk[]) {
    const update = (next: Sections) => {
      if (next.staged || next.unstaged) this.#sections.set(path, next);
      else this.#sections.delete(path);
      if ((this.#files.get(path) ?? none) === none) return;
      this.#files.delete(path);
      for (const listener of this.#listeners) listener();
    };
    update({ ...this.#sections.get(path), [section]: hunks });
    return () => {
      const next = { ...this.#sections.get(path) };
      delete next[section];
      update(next);
    };
  }

  file(path: string): FileComments {
    const known = this.#files.get(path);
    if (known) return known;
    const waiting = this.#waiting.filter((comment) => comment.path === path);
    const open = this.#open?.path === path ? this.#open : null;
    const file =
      waiting.length || open ? { waiting, open, sections: this.#sections.get(path) } : none;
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
    const removed = this.#removed;
    if (!this.#waiting.some((row) => row.id === removed.id))
      this.#waiting = [...this.#waiting, removed];
    this.#removed = null;
    this.persist();
  }

  forgetRemoved() {
    if (!this.#removed) return;
    this.#removed = null;
    this.#announce();
  }

  ready() {
    if (this.#open) return null;
    const latest = stored()[this.#session] ?? [];
    const current = merge(latest, this.#baseline, this.#waiting);
    if (
      current.length === this.#waiting.length &&
      current.every((row, i) => row === this.#waiting[i])
    )
      return current.length ? current : null;
    this.#waiting = current;
    if (this.#saved) this.#baseline = current;
    this.#announce();
    return null;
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
      const [high, low] = crypto.getRandomValues(new Uint32Array(2));
      this.#waiting = [...this.#waiting, { ...place, id: (high! >>> 11) * 2 ** 32 + low!, text }];
    }
    this.#removed = null;
    this.persist();
  }

  persist() {
    const saved = store(this.#session, this.#baseline, this.#waiting);
    this.#saved = saved !== null;
    if (saved) {
      this.#baseline = saved;
      this.#waiting = saved;
    }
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
