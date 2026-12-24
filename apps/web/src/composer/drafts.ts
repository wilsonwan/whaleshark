import { forgetCorrections } from "./learning";
import { editSpans, type Span } from "./spans";
import type { Bar } from "./dictate";
import {
  hideKeys,
  pendingAttachmentKeepMs,
  type Attachment,
  type AttachmentKind,
} from "@whaleshark/protocol";
import { useLayoutEffect, useSyncExternalStore } from "react";
import {
  useConnection,
  type Copied,
  type ConnectionStatus,
  type SessionSource,
  appFailures,
  expiredAttachmentText,
  type Failure,
} from "../sessions";
import {
  readDraft,
  savedPlaces,
  watchDrafts,
  writeDraft,
  type Place,
  type SavedDraft,
  type StartedFrom,
} from "./draft-store";
import { joinExcerpts, withExcerpts, type Excerpt } from "./excerpts";

/** The key the New session composer registers under, which no session's id can equal. */
export const newSessionKey = "";

/** A recording made in this app, kept to play it and to turn it into text. */
export interface Clip {
  durationMs: number;
  /** The loudness of equal parts of it, from 0 to 1. */
  levels: readonly number[];
  wav: Uint8Array;
}

export type Chip =
  | { state: "uploading"; file: FileInfo; controller: AbortController; clip?: Clip }
  | { state: "ready"; file: Attachment; since?: number; announcement?: number; clip?: Clip }
  | { state: "gone"; file: Attachment; message: string; announcement?: number; clip?: Clip }
  | { state: "failed"; file: FileInfo; message: string; announcement?: number; clip?: Clip };

export interface FileInfo {
  name: string;
  size: number;
  kind: AttachmentKind;
}

export const goneAttachmentText =
  "The server no longer has this attachment. The message goes without it.";
export const hiddenKeyText = "A key in this message was not kept. Add it again before you send it.";

const gone = (file: Attachment): Chip => ({ state: "gone", file, message: goneAttachmentText });

export function uploaded(files: readonly Attachment[] = [], failure?: Failure): Chip[] {
  return files.map((file) =>
    failure?.message === expiredAttachmentText &&
    (!failure.attachment || failure.attachment === file.id)
      ? gone(file)
      : { state: "ready", file, since: Date.now() },
  );
}

export function readyFiles(chips: readonly Chip[]) {
  return chips.flatMap((chip) => (chip.state === "ready" ? [chip.file] : []));
}

/** The chips a message can go with: all but those the server no longer has. */
export function usableChips(chips: readonly Chip[]) {
  return chips.filter((chip) => chip.state !== "gone");
}

export interface Insertion {
  original: string;
  originalSpans: readonly Span[];
  start: number;
  end: number;
  caret: number;
  scroll: number;
}

export interface Outgoing {
  text: string;
  excerpts: readonly Excerpt[];
  chips: readonly Chip[];
}

interface DraftState {
  excerpts: readonly Excerpt[];
  issue?: { project: string; number: number };
  /** The forge item the session is started from, sent to the server with the start. */
  from?: StartedFrom;
  /** What the worktree of the new session starts from. */
  base?: SavedDraft["base"];
  /** The messages on their way, which stay saved until the server has them. */
  outgoing: readonly Outgoing[];
  spans: readonly Span[];
  copied?: Copied;
  dictation?: Bar;
  insertion?: Insertion;
  text: string;
  taking: "edit" | "send" | null;
  chips: readonly Chip[];
  failure: string | null;
}

type SavedPart = Pick<DraftState, "text" | "excerpts" | "issue" | "from" | "base" | "chips">;

function reopened(saved: SavedDraft | null): SavedPart {
  const { text = "", excerpts = [], issue, from, base, files = [] } = saved ?? {};
  const oldest = Date.now() - pendingAttachmentKeepMs;
  const chips = files.map(({ file, since }): Chip =>
    since > oldest ? { state: "ready", file, since } : gone(file),
  );
  return { text, excerpts, issue, from, base, chips };
}

const joined = (...texts: (string | undefined)[]) => texts.filter(Boolean).join("\n");

function sentText({ outgoing }: DraftState) {
  return joined(...outgoing.map((message) => withExcerpts(message.excerpts, message.text)));
}

function toSave(state: DraftState, project: string | undefined) {
  const { outgoing, issue, from, base } = state;
  const [first] = outgoing;
  const lone = outgoing.length === 1 && !state.text && !state.excerpts.length ? first : undefined;
  const text = lone ? lone.text : joined(sentText(state), state.text);
  const excerpts = lone ? lone.excerpts : state.excerpts;
  const chips = [...outgoing.flatMap((message) => message.chips), ...state.chips];
  const files = chips.flatMap((chip) =>
    chip.state === "ready"
      ? [{ file: chip.file, since: chip.since ?? 0 }]
      : chip.state === "gone"
        ? [{ file: chip.file, since: 0 }]
        : [],
  );
  if (!text && !excerpts.length && !files.length) return null;
  return { text, excerpts, issue, from, base, project, ...(files.length && { files }) };
}

/** Both texts, or the one that holds the other. */
function bothTexts(mine: string, theirs: string) {
  if (mine.includes(theirs)) return mine;
  return theirs.includes(mine) ? theirs : joined(mine, theirs);
}

function bothChips(mine: readonly Chip[], theirs: readonly Chip[]) {
  const ids = new Set(mine.map((chip) => ("id" in chip.file ? chip.file.id : undefined)));
  return [...mine, ...theirs.filter((chip) => !("id" in chip.file && ids.has(chip.file.id)))];
}

/** What a person writes in one place, saved at each change. Without a place it is never saved. */
export class Draft {
  #state: DraftState = {
    spans: [],
    excerpts: [],
    outgoing: [],
    text: "",
    taking: null,
    chips: [],
    failure: null,
  };
  #announcement = 0;
  #listeners = new Set<() => void>();
  #place: Place | undefined;
  /** What this window last read or wrote in the store. */
  #stored: string | null = null;
  #saved = "null";
  #project: string | undefined;
  #dropped = false;

  constructor(place?: Place) {
    this.#place = place;
    if (!place) return;
    const { raw, saved } = readDraft(place);
    this.#stored = raw;
    this.#project = saved?.project;
    if (!saved) return;
    this.#state = {
      ...this.#state,
      ...reopened(saved),
      ...(saved.hidden && { failure: hiddenKeyText }),
    };
    this.#saved = JSON.stringify(toSave(this.#state, this.#project));
  }

  /** Saves nothing from here on. */
  detach() {
    this.#place = undefined;
    this.#dropped = true;
  }

  /** Whether its session was deleted. */
  get dropped() {
    return this.#dropped;
  }

  get project() {
    return this.#project;
  }

  /** Notes the project of the draft's session, or the one a new session starts in. */
  belongsTo(project: string) {
    if (project === this.#project) return;
    this.#project = project;
    this.#save();
  }

  #save() {
    if (!this.#place || JSON.stringify(toSave(this.#state, this.#project)) === this.#saved) return;
    const { raw, saved } = readDraft(this.#place);
    if (raw !== this.#stored && saved) this.#join(reopened(saved));
    const next = toSave(this.#state, this.#project);
    this.#stored = writeDraft(this.#place, next);
    this.#saved = JSON.stringify(next);
  }

  #join(theirs: SavedPart) {
    const mine = this.#state;
    const text = bothTexts(mine.text, theirs.text);
    this.#state = {
      ...mine,
      text,
      spans: editSpans(mine.spans, mine.text, text),
      excerpts: joinExcerpts(mine.excerpts, theirs.excerpts),
      issue: mine.issue ?? theirs.issue,
      from: mine.from ?? theirs.from,
      base: mine.base ?? theirs.base,
      chips: bothChips(mine.chips, theirs.chips),
    };
  }

  /**
   * Takes over what another window saved. A text with a key in it stays, as the saved one lacks
   * the key.
   */
  follow() {
    if (!this.#place) return;
    const { raw, saved } = readDraft(this.#place);
    const mine = this.#state;
    if (raw === this.#stored || hideKeys(mine.text) !== mine.text) return;
    this.#stored = raw;
    this.#project = saved?.project ?? this.#project;
    const theirs = reopened(saved);
    const sent = sentText(mine);
    const waits = !!sent && (theirs.text === sent || theirs.text.startsWith(sent + "\n"));
    const text = waits ? theirs.text.slice(sent.length + 1) : theirs.text;
    const kept = mine.chips.filter(({ state }) => state === "uploading" || state === "failed");
    const own = new Map(mine.chips.map((chip) => ["id" in chip.file ? chip.file.id : "", chip]));
    this.#state = {
      ...mine,
      ...theirs,
      text,
      insertion: undefined,
      spans: editSpans(mine.spans, mine.text, text),
      outgoing: waits ? mine.outgoing : [],
      chips: [
        ...theirs.chips.map((chip) => own.get("id" in chip.file ? chip.file.id : "") ?? chip),
        ...kept,
      ],
      ...(saved?.hidden && { failure: hiddenKeyText }),
    };
    this.#saved = JSON.stringify(toSave(this.#state, this.#project));
    for (const listener of this.#listeners) listener();
  }

  read = () => this.#state;

  get occupied() {
    const kind = this.#state.dictation?.kind;
    return (
      kind === "listening" ||
      kind === "transcribing" ||
      kind === "recording" ||
      !!this.#state.text ||
      this.#state.excerpts.length > 0 ||
      this.#state.chips.length > 0 ||
      this.#state.taking !== null
    );
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  update(change: Partial<DraftState>) {
    this.#state = {
      ...this.#state,
      ...(change.text !== undefined && {
        ...(!change.text && { issue: undefined, from: undefined, base: undefined }),
        insertion: undefined,
        spans: change.spans ?? editSpans(this.#state.spans, this.#state.text, change.text),
      }),
      ...change,
    };
    this.#save();
    for (const listener of this.#listeners) listener();
  }

  remove(chip: Chip) {
    if (chip.state === "uploading") chip.controller.abort();
    this.update({ chips: this.#state.chips.filter((other) => other !== chip) });
  }

  finish(chip: Chip, result: Exclude<Chip, { state: "uploading" }>) {
    if (!this.#state.chips.includes(chip)) return;
    const completed = {
      ...result,
      ...(result.state === "ready" && { since: Date.now() }),
      announcement: ++this.#announcement,
    };
    this.update({
      chips: this.#state.chips.map((current) => (current === chip ? completed : current)),
    });
  }

  dropUploads() {
    for (const chip of this.#state.chips) {
      if (chip.state !== "uploading") continue;
      chip.controller.abort();
      this.finish(chip, { state: "failed", file: chip.file, message: appFailures.connection_lost });
    }
  }
}

const drafts = new Map<string, Map<string, Draft>>();

/** Keeps the open drafts in step with the other windows of the app. */
export function followDrafts() {
  return watchDrafts(({ machine, session }) => drafts.get(machine)?.get(session)?.follow());
}

export function machineOf(status: ConnectionStatus) {
  return status.source === "server" ? (status.state.machine ?? "") : "local";
}

export function draftFor(session: string, machine: string) {
  let sessions = drafts.get(machine);
  if (!sessions) {
    sessions = new Map();
    drafts.set(machine, sessions);
  }
  let draft = sessions.get(session);
  if (!draft) {
    draft = new Draft({ machine, session });
    sessions.set(session, draft);
  }
  return draft;
}

export function isCurrentDraft(machine: string, session: string, draft: Draft) {
  return drafts.get(machine)?.get(session) === draft;
}

export function sessionDraft(source: SessionSource, session: string) {
  return draftFor(session, machineOf(source.getConnection()));
}

export function clearNewSessionAttachments(keep?: Draft) {
  for (const sessions of drafts.values()) {
    const draft = sessions.get(newSessionKey);
    if (!draft || draft === keep) continue;
    for (const chip of draft.read().chips) {
      if (chip.state === "uploading") chip.controller.abort();
    }
    draft.update({ chips: [], failure: null });
  }
}

export function useDraft(session: string, project?: string) {
  const machine = machineOf(useConnection());
  const draft = draftFor(session, machine);
  useLayoutEffect(() => {
    if (project !== undefined) draft.belongsTo(project);
  }, [draft, project]);
  const state = useSyncExternalStore(draft.subscribe, draft.read);
  return { draft, machine, ...state };
}

export function getDraft(session: string) {
  return drafts.get("local")?.get(session)?.read().text ?? "";
}

export function setDraft(session: string, text: string) {
  draftFor(session, "local").update({ text });
}

function dropDraft(place: Place) {
  const draft = drafts.get(place.machine)?.get(place.session);
  drafts.get(place.machine)?.delete(place.session);
  draft?.detach();
  draft?.dropUploads();
  writeDraft(place, null);
}

function savedOn(machine: string) {
  return savedPlaces().filter((place) => place.machine === machine);
}

/**
 * Drops the drafts of deleted sessions. A session goes only with its project, so one that is
 * unlisted while its project is listed is an archived one.
 */
export function dropMissingDrafts(
  machine: string,
  sessions: ReadonlySet<string>,
  projects: ReadonlySet<string>,
) {
  const open = [...(drafts.get(machine)?.keys() ?? [])];
  const known = new Set([...open, ...savedOn(machine).map(({ session }) => session)]);
  for (const session of known) {
    if (session === newSessionKey || sessions.has(session)) continue;
    const place = { machine, session };
    const project = drafts.get(machine)?.get(session)?.project ?? readDraft(place).saved?.project;
    if (project !== undefined && !projects.has(project)) dropDraft(place);
  }
}

export function dropMachineUploads(machine: string) {
  for (const draft of drafts.get(machine)?.values() ?? []) draft.dropUploads();
}

/** Lets go of a connection's drafts, which come back from the store when it is used again. */
export function closeMachineDrafts(machine: string) {
  dropMachineUploads(machine);
  drafts.delete(machine);
  forgetCorrections(machine);
}

export function deleteMachineDrafts(machine: string) {
  for (const draft of drafts.get(machine)?.values() ?? []) draft.detach();
  closeMachineDrafts(machine);
  for (const place of savedOn(machine)) writeDraft(place, null);
}

/** Where the new session written last is, and the project it was for. */
export function lastNewSession(machines: ReadonlySet<string>) {
  const written = savedPlaces().flatMap((place) => {
    const { saved } = readDraft(place);
    return place.session === newSessionKey && machines.has(place.machine) && saved
      ? [{ machine: place.machine, project: saved.project, at: saved.at }]
      : [];
  });
  return written.sort((a, b) => b.at - a.at)[0];
}

export function resetDrafts() {
  for (const machine of drafts.keys()) dropMachineUploads(machine);
  drafts.clear();
  forgetCorrections();
}
