import { newKey } from "../sessions";
import { hideKeys, messageKeySchema } from "@whaleshark/protocol";
import { useCallback, useSyncExternalStore } from "react";
import { Draft } from "../composer";
import type { Hunk } from "../diff";
import { placeComments } from "./passages";
export { placeComments, placeKey } from "./passages";

export type Section = "staged" | "unstaged";

export interface LinePlace {
  section?: Section;
  side: "old" | "new";
  /** Null when the change does not say where in the file it is. */
  line: number | null;
  startLine?: number;
  origin?: "file";
  code: string;
  /** The change, hunk and row it was written at, which only tells equal lines apart. */
  at: string;
}

export interface LineComment extends LinePlace {
  id: number;
  path: string;
  text: string;
}

export interface OpenComment extends LineComment {
  isNew?: true;
}

type Sections = Partial<Record<Section, { hunks: readonly Hunk[]; current: boolean }>>;

type WorkingTree = ReadonlyMap<string, ReadonlySet<Section>>;

function missingFromTree(comment: LineComment, tree: WorkingTree, loaded?: Sections) {
  for (const section of tree.get(comment.path) ?? []) {
    if (comment.startLine && comment.section !== section) continue;
    const diff = loaded?.[section];
    if (!diff?.current || placeComments([comment], [diff.hunks]).size) return false;
  }
  return true;
}

export interface FileComments {
  sections?: Sections;
  waiting: readonly LineComment[];
  open: OpenComment | null;
}

const none: FileComments = { waiting: [], open: null };
const storageKey = "whaleshark.comments";
const mostCachedSessions = 50;
const longestQuotedLine = 400;

function newCommentId() {
  const [high, low] = crypto.getRandomValues(new Uint32Array(2));
  return (high! >>> 11) * 2 ** 32 + low!;
}

const byPlace = (a: LineComment, b: LineComment) =>
  a.path === b.path
    ? (a.startLine ?? a.line ?? 0) - (b.startLine ?? b.line ?? 0)
    : a.path < b.path
      ? -1
      : 1;

export function lineName({ side, line, startLine }: LinePlace) {
  const numbers = startLine
    ? `lines ${startLine}–${line}`
    : line === null
      ? "line"
      : `line ${line}`;
  return side === "old" ? `removed ${numbers}` : numbers;
}

export const placeName = (comment: LineComment) => `${comment.path}, ${lineName(comment)}`;

function quoteLine(code: string) {
  const line = Array.from(code);
  return (
    "> " +
    (line.length > longestQuotedLine ? line.slice(0, longestQuotedLine).join("") + "…" : code)
  );
}

export function commentsMessage(comments: readonly LineComment[]): string {
  return comments
    .toSorted(byPlace)
    .map((comment) => {
      const code = comment.startLine
        ? comment.code.split("\n")
        : comment.code.trim()
          ? [comment.code.trim()]
          : [];
      const quote = code.length ? code.map(quoteLine).join("\n") + "\n\n" : "";
      return `${placeName(comment)}\n${quote}${comment.text}`;
    })
    .join("\n\n");
}

interface StoredComment extends LineComment {
  messageKey?: string;
  fingerprint?: string;
}

type Stored = Record<string, StoredComment[]>;

function isComment(value: unknown): value is LineComment {
  const row = value as LineComment | null;
  return (
    typeof row === "object" &&
    row !== null &&
    typeof row.id === "number" &&
    (row.side === "old" || row.side === "new") &&
    (row.line === null || typeof row.line === "number") &&
    (row.origin === undefined || row.origin === "file") &&
    (row.startLine === undefined ||
      (Number.isSafeInteger(row.startLine) &&
        row.startLine > 0 &&
        row.line !== null &&
        row.startLine < row.line)) &&
    [row.path, row.code, row.text, row.at].every((text) => typeof text === "string")
  );
}

function masked(comment: OpenComment) {
  return { ...comment, code: hideKeys(comment.code), text: hideKeys(comment.text) };
}

interface DraftSnapshot {
  key: string;
  raw: string;
}

function readDraft(key: string) {
  try {
    const raw = localStorage.getItem(key);
    const draft: unknown = JSON.parse(raw ?? "null");
    if (!raw || !isComment(draft)) return null;
    if ("isNew" in draft && draft.isNew !== true) return null;
    return { key, raw, draft: draft as OpenComment };
  } catch {
    return null;
  }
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

function sameRange(a: LinePlace, b: LinePlace) {
  return a.line === b.line && a.startLine === b.startLine && a.side === b.side;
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
    const unchanged = current?.text === hideKeys(row.text) && sameRange(current, row);
    if (current && edited && (edited !== row || unchanged)) merged.set(row.id, edited);
    else if (!edited && unchanged) merged.delete(row.id);
    local.delete(row.id);
  }
  for (const row of local.values()) merged.set(row.id, row);
  if (
    local.size &&
    waiting.length === merged.size &&
    waiting.every((row) => merged.get(row.id) === row)
  )
    return [...waiting];
  return [...merged.values()];
}

const commentIds = (comments: readonly LineComment[]) => comments.map(({ id }) => id).join(",");

interface Pending {
  ids: string;
  text: string;
  key: string;
}

function fingerprint(text: string) {
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++)
    hash = BigInt.asUintN(64, (hash ^ BigInt(text.charCodeAt(i))) * 0x100000001b3n);
  return hash.toString(16);
}

function savedPending(rows: StoredComment[]): Pending | undefined {
  const first = rows[0];
  if (!first?.messageKey) return;
  const key = messageKeySchema.safeParse(first.messageKey);
  const text = commentsMessage(rows);
  if (key.success && first.fingerprint === fingerprint(text))
    return { key: key.data, text, ids: commentIds(rows) };
}

function store(
  all: Stored,
  session: string,
  before: readonly LineComment[],
  waiting: readonly LineComment[],
  pending?: Pending,
) {
  const { [session]: latest = [], ...others } = all;
  const comments = merge(latest, before, waiting);
  const rows: StoredComment[] = comments.map((comment) => ({
    ...masked(comment),
    messageKey: undefined,
    fingerprint: undefined,
  }));
  const previous = savedPending(latest);
  if (rows[0] && (pending || previous)) {
    const text = commentsMessage(comments);
    const ids = commentIds(comments);
    const match = previous?.ids === ids && previous.text === text ? previous : pending;
    if (match?.ids === ids && match.text === text) {
      rows[0].messageKey = match.key;
      rows[0].fingerprint = fingerprint(commentsMessage(rows));
    }
  }
  const next = comments.length ? { ...others, [session]: rows } : others;
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
    return comments;
  } catch {
    return null;
  }
}

/** The comments on a session's changes that wait to be sent, stored with every key masked. */
export class SessionComments {
  #pending?: Pending;
  #saved = true;
  #draftSaved = true;
  #draftKey: string;
  #draftPrefix: string;
  #recovery = new Map<number, DraftSnapshot>();
  #storedDraft: DraftSnapshot | null = null;
  #baseline: readonly LineComment[];
  #waiting: readonly LineComment[];
  #anchor?: LinePlace;
  #problem: string | null = null;
  problem = () => this.#problem;

  #mismatches = new Set<readonly LineComment[]>();
  #workingTree?: WorkingTree;
  #missing?: Set<LineComment>;
  missing = () => {
    if (this.#missing) return this.#missing;
    const missing = new Set([...this.#mismatches].flat());
    if (this.#workingTree) {
      const candidates = this.#open ? [...this.#waiting, this.#open] : this.#waiting;
      for (const comment of candidates) {
        if (comment.origin || !comment.section) continue;
        if (missingFromTree(comment, this.#workingTree, this.file(comment.path).sections))
          missing.add(comment);
      }
    }
    this.#missing = missing;
    return missing;
  };

  showWorkingTree(files: WorkingTree) {
    const update = (tree?: WorkingTree) => {
      this.#workingTree = tree;
      this.#locationsChanged();
    };
    update(files);
    return () => update();
  }

  reportMissing(missing: readonly LineComment[]) {
    const update = (present: boolean) => {
      if (present) this.#mismatches.add(missing);
      else this.#mismatches.delete(missing);
      this.#locationsChanged();
    };
    update(true);
    return () => update(false);
  }

  #inline: OpenComment | null = null;
  #open: OpenComment | null = null;
  #fields = new WeakMap<OpenComment, Draft>();
  #removed: LineComment | null = null;
  #removedIndex = 0;
  #sections = new Map<string, Sections>();
  #files = new Map<string, FileComments>();
  #listeners = new Set<() => void>();
  #session: string;

  constructor(session: string) {
    this.#session = session;
    const rows = stored()[session] ?? [];
    this.#waiting = rows;
    this.#restoreKey(rows);
    this.#baseline = this.#waiting;
    this.#draftKey = `${storageKey}.draft.${session}`;
    this.#draftPrefix = `${storageKey}.drafts.${JSON.stringify(session)}.`;
    try {
      const keys = Object.keys(localStorage).filter((key) => key.startsWith(this.#draftPrefix));
      for (const key of [...keys, this.#draftKey]) {
        const restored = readDraft(key);
        if (restored) this.#recovery.set(restored.draft.id, restored);
      }
    } catch {
      return;
    }
    this.#nextDraft();
  }

  #recover(id: number) {
    const snapshot = this.#recovery.get(id);
    if (!snapshot) return null;
    const restored = readDraft(snapshot.key);
    if (
      restored?.raw === snapshot.raw &&
      (restored.draft.isNew || this.#waiting.some((row) => row.id === id))
    )
      return restored;
    this.#recovery.delete(id);
    return null;
  }

  #nextDraft() {
    for (const id of this.#recovery.keys()) {
      const restored = this.#recover(id);
      if (!restored) continue;
      this.#open = restored.draft;
      this.#storedDraft = restored;
      return;
    }
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  waiting = () => this.#waiting;
  get session() {
    return this.#session;
  }
  draft = () => this.#open;

  field(open: OpenComment) {
    const existing = this.#fields.get(open);
    if (existing) return existing;
    const words = new Draft();
    words.update({ text: open.text });
    words.subscribe(() => {
      const { text } = words.read();
      if (this.#open === open && text !== open.text) this.write(text);
    });
    this.#fields.set(open, words);
    return words;
  }

  detached = () => (this.#inline === this.#open ? null : this.#open);

  showEditor(open: OpenComment) {
    this.#inline = open;
    this.#announce();
    return () => {
      this.#inline = null;
      this.#announce();
    };
  }
  saved = () => this.#saved && this.#draftSaved;
  removed = () => this.#removed;

  canReload() {
    return this.saved() && !this.#open && !this.#removed && this.#listeners.size === 0;
  }

  showSection(path: string, section: Section, hunks: readonly Hunk[], current: boolean) {
    const update = (next: Sections) => {
      if (next.staged || next.unstaged) this.#sections.set(path, next);
      else this.#sections.delete(path);
      if ((this.#files.get(path) ?? none) === none) return;
      this.#files.delete(path);
      this.#locationsChanged();
    };
    update({ ...this.#sections.get(path), [section]: { hunks, current } });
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

  #switchEditor() {
    this.#anchor = undefined;
    this.#problem = null;
    if (this.#open && this.#draftSaved && this.#recovery.has(this.#open.id)) {
      this.#open = null;
      this.#storedDraft = null;
    } else this.#keepWritten();
  }

  choose(
    path: string,
    place: LinePlace,
    extend: boolean,
    range: (anchor: LinePlace) => LinePlace | null,
  ) {
    const open = this.#open;
    if (!extend || !open) return this.open(path, place);
    const anchor = this.#anchor ?? {
      ...open,
      startLine: undefined,
      code: open.code.slice(open.code.lastIndexOf("\n") + 1),
    };
    const next =
      path === open.path && anchor.section === place.section && anchor.origin === place.origin
        ? range(anchor)
        : null;
    if (!next) {
      this.#problem = "Choose lines on one side of the same hunk, section and file, without gaps.";
    } else {
      this.#problem = null;
      this.#anchor = anchor;
      this.#open = { ...next, path, text: open.text, isNew: open.isNew, id: open.id };
      if (open.text || this.#storedDraft) this.#storeDraft();
    }
    this.#announce();
  }

  open(path: string, place: LinePlace) {
    this.#switchEditor();
    this.#anchor = place;
    this.#problem = null;
    this.#open = { ...place, path, text: "", id: newCommentId(), isNew: true };
    this.#announce();
  }

  edit(comment: LineComment) {
    this.#switchEditor();
    const draft = this.#recover(comment.id);
    this.#open = draft?.draft ?? { ...comment };
    this.#storedDraft = draft;
    this.#announce();
  }

  write(text: string) {
    if (!this.#open) return;
    this.#open.text = text;
    const saved = this.saved();
    this.#storeDraft();
    if (saved !== this.saved()) this.#announce();
  }

  #storeDraft() {
    try {
      if (this.#open) {
        const raw = JSON.stringify(masked(this.#open));
        const id = this.#open.id;
        const primary = readDraft(this.#draftKey);
        const extra = this.#draftPrefix + id;
        const useExtra = primary ? primary.draft.id !== id : localStorage.getItem(extra) !== null;
        const key = useExtra ? extra : this.#draftKey;
        localStorage.setItem(key, raw);
        this.#storedDraft = { key, raw };
        if (this.#recovery.has(id)) this.#recovery.set(id, this.#storedDraft);
      } else if (this.#storedDraft !== null) {
        const { key, raw } = this.#storedDraft;
        if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
        this.#storedDraft = null;
      }
      this.#draftSaved = true;
    } catch {
      this.#draftSaved = false;
    }
  }

  #clearDraft() {
    this.#anchor = undefined;
    this.#problem = null;
    if (this.#open) this.#recovery.delete(this.#open.id);
    this.#open = null;
    this.#storeDraft();
  }

  close() {
    this.#clearDraft();
    this.#nextDraft();
    this.#announce();
  }

  /** Lets the written comment wait. An emptied one is removed. */
  save() {
    this.#keepWritten();
    this.#nextDraft();
    this.#announce();
  }

  remove(comment: LineComment) {
    this.#recovery.delete(comment.id);
    const editing = this.#open?.id === comment.id;
    if (editing) {
      this.#open = null;
      this.#storedDraft = null;
      this.#draftSaved = true;
    }
    this.#removedIndex = this.#waiting.indexOf(comment);
    this.#waiting = this.#waiting.filter((other) => other.id !== comment.id);
    this.#removed = comment;
    if (editing) this.#nextDraft();
    this.persist();
  }

  undoRemove() {
    if (!this.#removed) return;
    const removed = this.#removed;
    if (!this.#waiting.some((row) => row.id === removed.id))
      this.#waiting = this.#waiting.toSpliced(this.#removedIndex, 0, removed);
    this.#removed = null;
    this.persist();
  }

  forgetRemoved() {
    if (!this.#removed) return;
    this.#removed = null;
    this.#announce();
  }

  #restoreKey(rows: Stored[string]) {
    const saved = savedPending(rows);
    if (saved && saved.key !== this.#pending?.key) this.#pending = saved;
  }

  prepareKey(text: string) {
    const ids = commentIds(this.#waiting);
    if (this.#pending?.ids !== ids || this.#pending.text !== text)
      this.#pending = { ids, text, key: newKey() };
    this.persist();
    return this.#saved ? (this.#pending?.key ?? null) : null;
  }

  ready() {
    if (this.#open) return null;
    const latest = stored()[this.#session] ?? [];
    this.#restoreKey(latest);
    const current = merge(latest, this.#baseline, this.#waiting);
    if (
      current.length === this.#waiting.length &&
      current.every((row, i) => row === this.#waiting[i])
    )
      return current.length ? current : null;
    if (current.length === 0) this.#pending = undefined;
    this.#waiting = current;
    if (this.#saved) this.#baseline = current;
    this.#announce();
    return null;
  }

  sent(comments: readonly LineComment[]) {
    const edit = this.#open;
    if (edit && this.#waiting.some((row) => row.id === edit.id && comments.includes(row))) {
      this.#storedDraft = null;
      this.#open = { ...edit, id: newCommentId(), isNew: true };
      this.#storeDraft();
    }
    this.#pending = undefined;
    this.#waiting = this.#waiting.filter((comment) => !comments.includes(comment));
    this.#removed = null;
    this.persist();
  }

  #keepWritten() {
    const written = this.#open;
    if (!written) return;
    if (this.#draftSaved && this.#recovery.has(written.id) && !this.#recover(written.id)) {
      this.#open = null;
      this.#storedDraft = null;
      this.ready();
      return;
    }
    this.#clearDraft();
    const text = written.text.trim();
    const { isNew, ...comment } = written;
    const before = this.#waiting.find((row) => row.id === written.id);
    if (!text) {
      if (before) this.remove(before);
      return;
    }
    if (before) {
      if (before.text === text && sameRange(before, comment)) return;
      const changed = { ...comment, text };
      this.#waiting = this.#waiting.map((comment) => (comment === before ? changed : comment));
    } else if (isNew) {
      this.#waiting = [...this.#waiting, { ...comment, text }];
    } else return;
    this.#removed = null;
    this.persist();
  }

  #discardRemovedEdits(saved: readonly LineComment[]) {
    const primary = readDraft(this.#draftKey);
    try {
      for (const { id } of this.#baseline) {
        if (saved.some((row) => row.id === id)) continue;
        localStorage.removeItem(primary?.draft.id === id ? this.#draftKey : this.#draftPrefix + id);
      }
    } catch {
      this.#draftSaved = false;
    }
  }

  persist() {
    if (!this.#draftSaved) this.#storeDraft();
    const all = stored();
    if (this.#baseline.length && !all[this.#session]?.length) this.#pending = undefined;
    const saved = store(all, this.#session, this.#baseline, this.#waiting, this.#pending);
    this.#saved = saved !== null;
    if (saved) {
      this.#discardRemovedEdits(saved);
      this.#baseline = saved;
      this.#waiting = saved;
    }
    this.#announce();
  }

  #announce() {
    this.#files.clear();
    this.#locationsChanged();
  }

  #locationsChanged() {
    this.#missing = undefined;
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

export function useFileComments(comments: SessionComments, path: string | null): FileComments {
  const read = useCallback(() => (path === null ? none : comments.file(path)), [comments, path]);
  return useSyncExternalStore(comments.subscribe, read, read);
}
