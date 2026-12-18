import { forgetCorrections } from "./learning";
import { editSpans, type Span } from "./spans";
import type { Bar } from "./dictate";
import type { Attachment, AttachmentKind } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import {
  useConnection,
  type Copied,
  type ConnectionStatus,
  type SessionSource,
} from "../sessions/data";
import { appFailures, expiredAttachmentText, type Failure } from "../sessions/project-actions";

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
  | { state: "ready"; file: Attachment; announcement?: number; clip?: Clip }
  | { state: "failed"; file: FileInfo; message: string; announcement?: number; clip?: Clip };

export interface FileInfo {
  name: string;
  size: number;
  kind: AttachmentKind;
}

export function uploaded(files: readonly Attachment[] = [], failure?: Failure): Chip[] {
  return files.map((file) =>
    failure?.message === expiredAttachmentText &&
    (!failure.attachment || failure.attachment === file.id)
      ? { state: "failed", file, message: failure.message }
      : { state: "ready", file },
  );
}

export function readyFiles(chips: readonly Chip[]) {
  return chips.flatMap((chip) => (chip.state === "ready" ? [chip.file] : []));
}

export interface Insertion {
  original: string;
  originalSpans: readonly Span[];
  start: number;
  end: number;
  caret: number;
  scroll: number;
}

interface DraftState {
  quote?: string;
  issue?: { project: string; number: number };
  /** The forge item the session is started from, sent to the server with the start. */
  from?: { project: string; kind: "issue" | "pullRequest"; number: number };
  spans: readonly Span[];
  copied?: Copied;
  dictation?: Bar;
  insertion?: Insertion;
  text: string;
  taking: "edit" | "send" | null;
  chips: readonly Chip[];
  failure: string | null;
}

export class Draft {
  #state: DraftState = { spans: [], text: "", taking: null, chips: [], failure: null };
  #announcement = 0;
  #listeners = new Set<() => void>();

  read = () => this.#state;

  get occupied() {
    const kind = this.#state.dictation?.kind;
    return (
      kind === "listening" ||
      kind === "transcribing" ||
      kind === "recording" ||
      !!this.#state.text ||
      !!this.#state.quote ||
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
        ...(!change.text && { issue: undefined, from: undefined }),
        insertion: undefined,
        spans: change.spans ?? editSpans(this.#state.spans, this.#state.text, change.text),
      }),
      ...change,
    };
    for (const listener of this.#listeners) listener();
  }

  remove(chip: Chip) {
    if (chip.state === "uploading") chip.controller.abort();
    this.update({ chips: this.#state.chips.filter((other) => other !== chip) });
  }

  finish(chip: Chip, result: Exclude<Chip, { state: "uploading" }>) {
    if (!this.#state.chips.includes(chip)) return;
    const completed = { ...result, announcement: ++this.#announcement };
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
    draft = new Draft();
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

export function useDraft(session: string) {
  const machine = machineOf(useConnection());
  const draft = draftFor(session, machine);
  const state = useSyncExternalStore(draft.subscribe, draft.read);
  return { draft, machine, ...state };
}

export function getDraft(session: string) {
  return drafts.get("local")?.get(session)?.read().text ?? "";
}

export function setDraft(session: string, text: string) {
  draftFor(session, "local").update({ text });
}

export function dropMissingDrafts(machine: string, ids: ReadonlySet<string>) {
  const sessions = drafts.get(machine);
  if (!sessions) return;
  for (const [id, draft] of sessions) {
    if (!id || ids.has(id)) continue;
    sessions.delete(id);
    draft.dropUploads();
  }
}

export function dropMachineUploads(machine: string) {
  for (const draft of drafts.get(machine)?.values() ?? []) draft.dropUploads();
}

export function forgetMachineDrafts(machine: string) {
  dropMachineUploads(machine);
  drafts.delete(machine);
  forgetCorrections(machine);
}

export function resetDrafts() {
  for (const machine of drafts.keys()) dropMachineUploads(machine);
  drafts.clear();
  forgetCorrections();
}
