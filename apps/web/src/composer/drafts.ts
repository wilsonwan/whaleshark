import { MessageSecrets } from "./message-secrets";
import { answerPlaces, clearAnswers, savedAnswers } from "./answer-store";
import type { PastedText } from "./paste";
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
  newKey,
  useConnection,
  type Copied,
  type ConnectionStatus,
  type SessionSource,
  appFailures,
  expiredAttachmentText,
  type Failure,
} from "../sessions";
import {
  hasMessage,
  onlyKeptChanged,
  onlyPasteCopiesChanged,
  mostSavedCharacters,
  readDraft,
  parseStored,
  savedPlaces,
  proofDrafts,
  watchDrafts,
  writeDraft,
  type Place,
  type DraftFile,
  type SavedDraft,
  type SavedMessage,
  type StartedFrom,
} from "./draft-store";
import { tooLong } from "./length";
import { joinExcerpts, pickedCommand, sameExcerpt, type Excerpt } from "./excerpts";
import { readUnsent, unsentPlaces, writeUnsent } from "./unsent-store";

export const sideChatPrefix = "side-chat:";
export const sideChatParent = (key: string) => key.slice(sideChatPrefix.length).split("\n")[0]!;

/** The key the New session composer registers under, which no session's id can equal. */
export const newSessionKey = "";

/** A recording made in this app, kept to play it and to turn it into text. */
export interface Clip {
  id: string;
  durationMs: number;
  /** The loudness of equal parts of it, from 0 to 1. */
  levels: readonly number[];
  wav: Uint8Array;
}

export type Chip = { picture?: File; paste?: PastedText; pasteId?: string } & (
  | { state: "uploading"; file: FileInfo; controller: AbortController; clip?: Clip }
  | {
      state: "ready";
      file: DraftFile;
      since?: number;
      announcement?: number;
      clip?: Clip;
      /** It was sent with an earlier message and goes out again. */
      again?: true;
    }
  | { state: "gone"; file: DraftFile; message: string; announcement?: number; clip?: Clip }
  | { state: "failed"; file: FileInfo; message: string; announcement?: number; clip?: Clip }
);

export interface FileInfo {
  note?: string;
  name: string;
  size: number;
  kind: AttachmentKind;
}

export const goneAttachmentText =
  "The server no longer has this attachment. Reattach or remove it before sending.";
export const archivedText = "This session was archived, so the message was not sent.";
export const hiddenKeyText = "A key in this message was not kept. Add it again before you send it.";

const mostKept = 20;
const keptFullText = `You can keep up to ${mostKept} messages in this session.`;
const startsFullText = `${mostKept} messages are starting or did not start. Put one back or remove one first.`;
const keptUnsavedText = "Could not save kept messages on this device.";
const startsUnsavedText = "Could not save the message on this device, so nothing was sent.";

const gone = (file: Attachment, paste?: PastedText): Chip => ({
  state: "gone",
  file,
  paste,
  message: paste
    ? "The server no longer has this attachment. Try uploading it again."
    : goneAttachmentText,
});

export function uploaded(
  files: readonly (DraftFile & { pasted?: string })[] = [],
  failure?: Failure,
  originals: readonly Chip[] = [],
): Chip[] {
  return files.map(({ pasted, ...file }) => {
    const paste = pasted ? restoredPaste(pasted) : undefined;
    const original = originals.find(
      (chip) => chip.state === "ready" && chip.file.id === file.id && chip.clip,
    );
    if (
      failure?.message === expiredAttachmentText &&
      (!failure.attachment || failure.attachment === file.id)
    ) {
      return original?.clip
        ? {
            state: "failed",
            file,
            clip: original.clip,
            message: "The recording expired. Try again.",
          }
        : gone(file, paste);
    }
    return original ?? { state: "ready", file, since: Date.now(), paste };
  });
}

/** The files of a message that was sent, to go out with another one. */
export const sentAgain = (restoredBy: string, files: readonly Attachment[] = []): Chip[] =>
  files.map((file) => ({ state: "ready", file: { ...file, restoredBy }, again: true }));

/** The ids of the files that an earlier message had. */
export const sentBefore = (chips: readonly Chip[]) =>
  chips.flatMap((chip) => (chip.state === "ready" && chip.again ? [chip.file.id] : []));

/** Marks the files again that an earlier message had. */
export const backAgain = (chips: readonly Chip[], again: readonly string[] = []) =>
  chips.map((chip): Chip =>
    chip.state === "ready" && again.includes(chip.file.id) ? { ...chip, again: true } : chip,
  );

export function readyFiles(chips: readonly Chip[]) {
  return chips.flatMap((chip) =>
    chip.state === "ready"
      ? [chip.paste ? { ...chip.file, pasted: chip.paste.text } : chip.file]
      : [],
  );
}

/** The chips a message can go with: all but those the server no longer has. */
export function usableChips(chips: readonly Chip[]) {
  return chips.filter((chip) => chip.state !== "gone");
}

export interface Insertion {
  recording?: { chip: Chip; index: number };
  original: string;
  originalCommand?: string;
  originalSpans: readonly Span[];
  start: number;
  end: number;
  caret: number;
  selectionEnd?: number;
  direction?: HTMLTextAreaElement["selectionDirection"];
  scroll: number;
}

/** The person's earlier message that the next one takes the place of. */
export type Replaced = NonNullable<SavedDraft["replaces"]>;

interface DraftState {
  command?: string;
  question?: Pick<DraftState, "text" | "excerpts"> & { key?: string };
  kept: readonly SavedMessage[];
  excerpts: readonly Excerpt[];
  issue?: { project: string; number: number };
  /** The forge item the session is started from, sent to the server with the start. */
  from?: StartedFrom;
  /** What the worktree of the new session starts from. */
  base?: SavedDraft["base"];
  replaces?: Replaced;
  restored?: SavedDraft["restored"];
  spans: readonly Span[];
  copied?: Copied;
  dictation?: Bar;
  insertion?: Insertion;
  text: string;
  uncertainRemoval?: true;
  taking: "edit" | "send" | null;
  resume?: { end: string; pending: boolean };
  chips: readonly Chip[];
  returnedOnArchive?: true;
  failure: string | null;
  /** What became of the words in the box, where nothing failed. It goes with the next `failure`. */
  note?: string;
}

export interface Exchange {
  /** What the message in the box is kept as, where that is not its own text. */
  words?: string;
  /** When it is kept, which tells it from the others: at least `nextKeptAt`. */
  at?: number;
  /** Whether it is on its way, so that it may arrive although nobody hears of it. */
  uncertain?: boolean;
  /** What this window still knows of the kept message, which is saved without its keys. */
  known?: SavedMessage;
  back?: Partial<Pick<DraftState, "text" | "chips">>;
}

type SavedPart = Pick<
  DraftState,
  | "command"
  | "question"
  | "text"
  | "excerpts"
  | "issue"
  | "from"
  | "base"
  | "chips"
  | "replaces"
  | "restored"
  | "returnedOnArchive"
  | "uncertainRemoval"
>;

function restoredPaste(text: string, id = newKey()): PastedText {
  return {
    id,
    text,
    lines: 1 + (text.match(/\r\n?|\n/gu)?.length ?? 0),
    start: 0,
    end: 0,
    into: "",
    retryOnly: true,
  };
}

function pendingPaste(text: string, id?: string): Chip {
  return {
    state: "failed",
    file: { name: "Pasted text.txt", size: new TextEncoder().encode(text).length, kind: "file" },
    message: "The upload was interrupted. Try again.",
    paste: restoredPaste(text, id),
  };
}

const uploadIds = new WeakMap<FileInfo, string>();

function uploadId(chip: Chip) {
  if (chip.paste || (chip.state !== "uploading" && chip.state !== "failed")) return;
  if (chip.clip) return chip.clip.id;
  const id = uploadIds.get(chip.file) ?? newKey();
  uploadIds.set(chip.file, id);
  return id;
}

function reopened(saved: SavedDraft | null): SavedPart {
  const {
    text = "",
    excerpts = [],
    issue,
    from,
    base,
    replaces,
    restored,
    files = [],
  } = saved ?? {};
  const oldest = Date.now() - pendingAttachmentKeepMs;
  const chips = files.map(({ file, since, again, pasted, pasteId }): Chip => {
    if (again) return { state: "ready", file, again };
    const paste = pasted ? restoredPaste(pasted, pasteId) : undefined;
    return since > oldest
      ? { state: "ready", file, since, paste, pasteId }
      : { ...gone(file, paste), pasteId };
  });
  for (const row of saved?.pending ?? []) chips.push(pendingPaste(row.pasted, row.id));
  for (const { id, ...file } of saved?.interrupted ?? []) {
    uploadIds.set(file, id);
    chips.push({
      state: "failed",
      file,
      message: "Upload interrupted. Remove this attachment and add it again.",
    });
  }
  const uncertainRemoval = saved?.uncertainRemoval;
  const pending = saved?.question;
  const question = pending && {
    key: pending.key,
    text: text.slice(0, pending.length),
    excerpts: excerpts.slice(0, pending.count),
  };
  return {
    question,
    command: saved?.command,
    text: pending?.length ? text.slice(pending.length + 1) : text,
    excerpts: excerpts.slice(pending?.count ?? 0),
    issue,
    from,
    base,
    replaces,
    restored,
    chips,
    uncertainRemoval,
    returnedOnArchive: saved?.returnedOnArchive,
  };
}

export const hasOriginal = (text: string, original: string) =>
  text === original || text.startsWith(original + "\n");

const joined = (...texts: (string | undefined)[]) => texts.filter(Boolean).join("\n");

function toSave(state: DraftState, project: string | undefined) {
  const { question } = state;
  const body = messageToSave(
    question
      ? {
          ...state,
          text: joined(question.text, state.text),
          excerpts: [...question.excerpts, ...state.excerpts],
        }
      : state,
  );
  const { returnedOnArchive } = state;
  const pending = question?.key && {
    key: question.key,
    length: hideKeys(question.text).length,
    count: question.excerpts.length,
  };
  if (!body && !state.kept.length && !returnedOnArchive) return null;
  return {
    text: "",
    ...body,
    project,
    ...(pending && { question: pending }),
    ...(returnedOnArchive && { returnedOnArchive }),
    ...(state.kept.length && { kept: state.kept }),
  };
}

function messageToSave(state: DraftState) {
  const { text, excerpts, issue, from, base, replaces } = state;
  const files = state.chips.flatMap((chip) => {
    const copy = { pasted: chip.paste?.text, pasteId: chip.paste?.id ?? chip.pasteId };
    if (chip.state === "ready")
      return [
        {
          file: chip.file,
          ...copy,
          since: chip.since ?? 0,
          ...(chip.again && { again: chip.again }),
        },
      ];
    return chip.state === "gone" ? [{ file: chip.file, ...copy, since: 0 }] : [];
  });
  const pending = state.chips.flatMap((chip) =>
    chip.paste && (chip.state === "uploading" || chip.state === "failed")
      ? [{ id: chip.paste.id, pasted: chip.paste.text }]
      : [],
  );
  const interrupted = state.chips.flatMap((chip) => {
    const id = uploadId(chip);
    const { name, kind, size } = chip.file;
    return id ? [{ id, name: hideKeys(name), kind, size }] : [];
  });
  if (
    !text &&
    !excerpts.length &&
    !files.length &&
    !pending.length &&
    !interrupted.length &&
    !replaces
  )
    return null;
  return {
    text,
    command: state.command,
    excerpts,
    issue,
    from,
    base,
    replaces,
    restored: state.restored,
    uncertainRemoval: state.uncertainRemoval,
    ...(state.failure === hiddenKeyText && { hidden: true as const }),
    ...(interrupted.length && { interrupted }),
    ...(pending.length && { pending }),
    ...(files.length && { files }),
  };
}

/** Both texts, or the one that holds the other. */
function bothTexts(mine: string, theirs: string) {
  if (mine.includes(theirs)) return mine;
  return theirs.includes(mine) ? theirs : joined(mine, theirs);
}

function chipKey(chip: Chip) {
  const upload = uploadId(chip);
  if (upload) return upload;
  if (!("id" in chip.file)) return chip.paste?.id ?? chip;
  return JSON.stringify([chip.file.id, chip.state === "ready" ? chip.file.restoredBy : undefined]);
}

function completedPastes(chips: readonly Chip[]) {
  return new Set(
    chips.flatMap((chip) => {
      const id = chip.paste?.id ?? chip.pasteId;
      return id && (chip.state === "ready" || chip.state === "gone") ? [id] : [];
    }),
  );
}

function bothChips(mine: readonly Chip[], theirs: readonly Chip[]) {
  const keys = new Set(mine.map(chipKey));
  const merged = [...mine, ...theirs.filter((chip) => !keys.has(chipKey(chip)))];
  const completed = completedPastes(merged);
  return merged.filter(
    (chip) => chip.state !== "failed" || !chip.paste || !completed.has(chip.paste.id),
  );
}

const omittedPaste = "There is not enough space to keep all pasted text after you close the app.";

/** What a person writes in one place, saved at each change. Without a place it is never saved. */
export class Draft {
  readonly secrets = new MessageSecrets();
  #state: DraftState = {
    kept: [],
    spans: [],
    excerpts: [],
    text: "",
    taking: null,
    chips: [],
    failure: null,
  };
  #announcement = 0;
  #uploadsTo?: Draft;
  #listeners = new Set<() => void>();
  #place: Place | undefined;
  /** What this window last read or wrote in the store. */
  #stored: string | null = null;
  #removed = new WeakMap<SavedMessage, { before: string; after: string | null }>();
  #saved: string | undefined = "null";
  #revision: object = {};
  #omitted = false;
  #project: string | undefined;
  #dropped = false;
  #retry?: ReturnType<typeof setTimeout>;

  get revision() {
    return this.#revision;
  }

  get pasteOmitted() {
    return this.#omitted;
  }

  get savingFailed() {
    return this.#retry !== undefined;
  }

  #stopRetry() {
    clearTimeout(this.#retry);
    this.#retry = undefined;
  }

  /** Only an answer has one. */
  readonly textLimit: number | undefined;

  /** Whether it is an answer or a message for the session itself, which a paused project refuses. */
  readonly stopsWithPause: boolean;

  constructor(place?: Place, textLimit?: number) {
    this.textLimit = textLimit;
    this.stopsWithPause =
      textLimit !== undefined || (!!place && !place.session.startsWith(sideChatPrefix));
    this.#place = place;
    if (!place) return;
    const { raw, saved } = readDraft(place);
    this.#stored = raw;
    this.#project = saved?.project;
    if (!saved) return;
    this.#state = {
      ...this.#state,
      ...reopened(saved),
      kept: saved.kept ?? [],
      ...(saved.hidden && { failure: hiddenKeyText }),
    };
    this.#saved = JSON.stringify(toSave(this.#state, this.#project));
  }

  /** Saves nothing from here on. */
  detach() {
    this.#stopRetry();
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

  async checkQuestion(source: SessionSource, session: string) {
    const key = this.#state.question?.key;
    if (!key) return;
    const result = await source.sideChatReceived(session, key);
    if (result.ok && key === this.#state.question?.key) this.finishQuestion(result.value);
  }

  finishQuestion(accepted: boolean) {
    const key = this.#state.question?.key;
    if (key) this.follow();
    const { question, text, excerpts } = this.#state;
    if (!question || question.key !== key) return;
    this.update({
      question: undefined,
      ...(!accepted && {
        text: joined(question.text, text),
        excerpts: joinExcerpts(question.excerpts, excerpts),
      }),
    });
  }

  saveExcerpt(excerpt: Excerpt) {
    const hadUnsent = this.hasUnsent;
    const before = this.#state;
    const stored = this.#stored;
    const excerpts = joinExcerpts(before.excerpts, [excerpt]);
    this.#state = { ...before, excerpts, failure: null, note: undefined };
    if (!this.#save("force")) {
      this.#state = before;
      this.#stored = stored;
      return false;
    }
    this.#revision = {};
    this.#notify(hadUnsent);
    return true;
  }

  #changed({ raw, saved }: ReturnType<typeof readDraft>) {
    return raw !== this.#stored && (!saved || !onlyPasteCopiesChanged(this.#stored, saved));
  }

  #recordSave(next: ReturnType<typeof toSave>, written: ReturnType<typeof writeDraft>) {
    this.#stopRetry();
    if (written.raw !== undefined) {
      this.#stored = written.raw;
      this.#omitted = written.omitted;
      this.#saved = JSON.stringify(next);
      if (!written.omitted) return;
    } else if (this.#omitted && this.#saved !== JSON.stringify(next)) {
      this.#omitted = false;
      this.#saved = undefined;
    }
    this.#retry = setTimeout(() => this.#publish(true), 2000);
  }

  /** Whether the draft is in the store now. */
  #save(how?: "retry" | "force") {
    if (!this.#place) return false;
    if (!how && JSON.stringify(toSave(this.#state, this.#project)) === this.#saved) {
      if (!this.#omitted) this.#stopRetry();
      return true;
    }
    const current = readDraft(this.#place);
    if (how === "retry" && this.#omitted && current.raw === null && !current.unavailable) {
      this.#discardPasteDraft();
      return true;
    }
    if (!current.unavailable && this.#changed(current)) {
      this.#join(current.saved);
      this.#stored = current.raw;
    }
    const next = toSave(this.#state, this.#project);
    const written = writeDraft(
      this.#place,
      next,
      how === "retry" ? "retry" : undefined,
      current.saved,
    );
    this.#recordSave(next, written);
    return written.raw !== undefined;
  }

  #discardRemovedUploads(saved: SavedDraft | null) {
    if (!this.#stored) return;
    const previous = parseStored(this.#stored);
    const pending = previous?.pending ?? [];
    const chips = this.#state.chips.filter((chip) => {
      const upload = uploadId(chip);
      if (
        upload &&
        previous?.interrupted?.some((row) => row.id === upload) &&
        saved?.interrupted &&
        !saved.interrupted.some((row) => row.id === upload)
      ) {
        if (chip.state === "uploading") chip.controller.abort();
        return false;
      }
      const id = chip.paste?.id;
      if (
        !id ||
        !pending.some((row) => row.id === id) ||
        saved?.evictedPastes?.includes(id) ||
        saved?.pending?.some((row) => row.id === id)
      )
        return true;
      if (chip.state === "uploading") chip.controller.abort();
      return chip.state === "ready" || chip.state === "gone";
    });
    if (chips.length !== this.#state.chips.length) this.#state = { ...this.#state, chips };
    return previous?.interrupted;
  }

  #join(saved: SavedDraft | null) {
    const known = this.#discardRemovedUploads(saved);
    this.#state = { ...this.#state, kept: saved?.kept ?? [] };
    const mine = this.#state;
    if (!saved && !mine.question?.key) return;
    const theirs = reopened(
      saved && {
        ...saved,
        interrupted: saved.interrupted?.filter((row) => !known?.some(({ id }) => id === row.id)),
      },
    );
    const previous =
      (mine.question || theirs.question) && this.#stored ? parseStored(this.#stored) : null;
    const previousKey = previous?.question?.key;
    const [writing, sending] = mine.question && !theirs.question ? [theirs, mine] : [mine, theirs];
    let { text: words, excerpts } = writing;
    if (!writing.question && !previousKey && previous && sending.question) {
      const sent = sending.question;
      if (previous.text === sent.text && words.startsWith(sent.text))
        words = words.slice(sent.text.length);
      excerpts = excerpts.filter(
        (row) =>
          !previous.excerpts?.some((old) => sameExcerpt(old, row)) ||
          !sent.excerpts.some((item) => sameExcerpt(item, row)),
      );
    }
    const text = bothTexts(words, sending.text);
    let question = mine.question ?? theirs.question;
    if (previousKey && question?.key === previousKey && mine.question?.key !== theirs.question?.key)
      question = mine.question?.key === previousKey ? theirs.question : mine.question;
    this.#state = {
      ...mine,
      question,
      text,
      command: pickedCommand(text, mine.command) ?? pickedCommand(text, theirs.command),
      spans: editSpans(mine.spans, mine.text, text),
      excerpts: joinExcerpts(excerpts, sending.excerpts),
      issue: mine.issue ?? theirs.issue,
      from: mine.from ?? theirs.from,
      base: mine.base ?? theirs.base,
      replaces: mine.replaces ?? theirs.replaces,
      uncertainRemoval: mine.uncertainRemoval ?? theirs.uncertainRemoval,
      chips: bothChips(mine.chips, theirs.chips),
    };
  }

  #discardPasteDraft() {
    this.#stopRetry();
    this.#stored = null;
    this.#saved = "null";
    this.#omitted = false;
    this.#state = {
      ...this.#state,
      ...reopened(null),
      kept: [],
      spans: [],
      insertion: undefined,
      note: undefined,
    };
  }

  /**
   * Takes over what another window saved. A text with a key in it stays, as the saved one lacks
   * the key.
   */
  follow() {
    if (!this.#place || (this.savingFailed && !this.#omitted)) return;
    const hadUnsent = this.hasUnsent;
    const { raw, saved, unavailable } = readDraft(this.#place);
    if (unavailable) return;
    if (this.#omitted) {
      if (raw !== null) return;
      this.#discardPasteDraft();
      return this.#publish(false, hadUnsent);
    }
    if (!this.#changed({ raw, saved })) return;
    if (onlyKeptChanged(this.#stored, saved)) {
      this.#stored = raw;
      this.#state = { ...this.#state, kept: saved?.kept ?? [] };
      this.#saved = JSON.stringify(toSave(this.#state, this.#project));
      return this.#notify(hadUnsent);
    }
    const before = this.#state;
    this.#discardRemovedUploads(saved);
    const mine = this.#state;
    if (hideKeys(mine.text) !== mine.text) {
      if (before !== mine) this.#notify(hadUnsent);
      return;
    }
    this.#stored = raw;
    this.#omitted = false;
    this.#project = saved?.project ?? this.#project;
    const theirs = reopened(saved);
    const completed = completedPastes(theirs.chips);
    const kept = mine.chips.filter(
      (chip) =>
        (chip.state === "uploading" || chip.state === "failed") &&
        !(chip.paste && completed.has(chip.paste.id)) &&
        !theirs.chips.some((other) => chipKey(other) === chipKey(chip)),
    );
    const own = new Map(mine.chips.map((chip) => [chipKey(chip), chip]));
    this.#state = {
      ...mine,
      ...theirs,
      kept: saved?.kept ?? [],
      insertion: undefined,
      spans: editSpans(mine.spans, mine.text, theirs.text),
      chips: [...theirs.chips.map((chip) => own.get(chipKey(chip)) ?? chip), ...kept],
      ...(saved?.hidden && { failure: hiddenKeyText }),
    };
    if (!saved?.interrupted && kept.some(uploadId)) this.#save("force");
    else this.#saved = JSON.stringify(toSave(this.#state, this.#project));
    this.#revision = {};
    this.#notify(hadUnsent);
  }

  #notify(hadUnsent: boolean) {
    if (this.#place && hadUnsent !== this.hasUnsent)
      for (const report of unsentReporters) report(this.#place.machine);
    for (const listener of this.#listeners) listener();
  }

  read = () => this.#state;

  get hasUnsent() {
    return this.occupied || !!this.#state.question || this.#state.kept.length > 0;
  }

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

  update(change: Partial<DraftState>, start = Infinity, movedTo?: string) {
    if (change.text !== undefined) this.secrets.follow(change.text);
    const { restored, replaces } = this.#state;
    const follow = <T extends Replaced>(message: T) => {
      if (change.text === undefined || !message.text || message.changed) return message;
      const offset = message.offset ?? 0;
      const next = offset + change.text.length - this.#state.text.length;
      if (change.replaces || change.restored) return { ...message, offset: next };
      if (
        start >= offset + message.text.length &&
        hasOriginal(change.text.slice(offset), message.text)
      )
        return message;
      if (
        offset &&
        (start < offset || start === Infinity) &&
        (next === 0
          ? change.text === this.#state.text.slice(offset)
          : change.text.endsWith(this.#state.text.slice(offset - 1)))
      )
        return { ...message, offset: next };
      return undefined;
    };
    const hadUnsent = this.hasUnsent;
    this.#state = {
      ...this.#state,
      ...(change.text !== undefined && {
        command: pickedCommand(change.text, this.#state.command),
        ...(!change.text && { issue: undefined, from: undefined, base: undefined }),
        ...(restored && { restored: follow(restored) }),
        ...(replaces && { replaces: follow(replaces) ?? { ...replaces, changed: true as const } }),
        insertion: undefined,
        uncertainRemoval: undefined,
        returnedOnArchive: undefined,
        spans: change.spans ?? editSpans(this.#state.spans, this.#state.text, change.text),
      }),
      ...(change.failure !== undefined && { note: undefined }),
      ...change,
    };
    if (change.text !== undefined && (restored?.command || replaces?.command)) {
      const end = (message?: Replaced) =>
        message?.text && !message.changed ? (message.offset ?? 0) + message.text.length + 1 : 0;
      const written = change.text.slice(
        Math.max(end(this.#state.restored), end(this.#state.replaces)),
      );
      for (const key of ["restored", "replaces"] as const) {
        const message = this.#state[key];
        if (message?.command && !pickedCommand(written, message.command))
          this.#state[key] = { ...message, command: undefined };
      }
    }
    if (movedTo !== undefined) this.#project = movedTo;
    this.#publish(false, hadUnsent, movedTo !== undefined);
  }

  #publish(retry: boolean, hadUnsent = this.hasUnsent, moving = false) {
    const before = this.#state;
    this.#save(retry || moving ? "retry" : undefined);
    if (!retry || this.#state !== before) this.#revision = {};
    else if (this.savingFailed) return;
    if (retry) this.#state = { ...this.#state };
    this.#noteOmitted();
    this.#notify(hadUnsent);
  }

  #noteOmitted() {
    if (this.#omitted) this.#state = { ...this.#state, note: omittedPaste };
    else if (this.#state.note === omittedPaste) this.#state = { ...this.#state, note: undefined };
  }

  /** Changes what stands beside the message in the box, which keeps its revision. */
  #updateBeside(change: Partial<Pick<DraftState, "kept" | "failure">>) {
    const hadUnsent = this.hasUnsent;
    this.#state = {
      ...this.#state,
      ...(change.failure !== undefined && { note: undefined }),
      ...change,
    };
    this.#noteOmitted();
    this.#notify(hadUnsent);
  }

  get #startsSessions() {
    return this.#place?.session === newSessionKey;
  }

  /** The earliest `at` for the next message that is kept. */
  get nextKeptAt() {
    return Math.max(Date.now(), (this.#state.kept[0]?.at ?? 0) + 1);
  }

  /**
   * Keeps the message in the box and puts the picked one in its place, in one write. Where it is
   * not saved, it changes nothing, says why in the box and gives false.
   */
  exchange(pick?: SavedMessage, options: Exchange = {}) {
    const { kept, chips, replaces, taking } = this.#state;
    if (replaces || taking || (pick && !kept.includes(pick))) return false;
    if (!pick && kept.length >= mostKept) {
      this.update({ failure: this.#startsSessions ? startsFullText : keptFullText });
      return false;
    }
    if (chips.some((chip) => chip.state === "uploading" || chip.state === "failed")) {
      this.update({ failure: "Finish uploads or remove failed files first." });
      return false;
    }
    const { words = this.#state.text, at = this.nextKeptAt, uncertain, known, back } = options;
    const body = messageToSave({ ...this.#state, text: words });
    if (!body && !pick) return false;
    const next = kept.filter((row) => row !== pick);
    if (body)
      next.unshift({
        ...body,
        project: this.#project,
        at,
        ...(uncertain && { uncertainRemoval: true as const }),
      });
    const picked = known ?? pick;
    return this.#changeKept(
      next,
      {
        ...reopened(picked ?? null),
        ...(this.#startsSessions && { uncertainRemoval: undefined }),
        spans: [],
        dictation: undefined,
        failure: picked?.hidden ? hiddenKeyText : null,
        ...back,
      },
      undefined,
      (this.#startsSessions && pick?.project) || this.#project,
    );
  }

  /**
   * Changes or drops the message kept at that time, and leaves what stands in the box alone.
   * Whether that is saved.
   */
  settleKept(at: number, change: Partial<SavedMessage> | null) {
    this.follow();
    if (!this.#place) return false;
    const current = readDraft(this.#place);
    const { saved } = current;
    if (current.unavailable) return false;
    if (!saved?.kept?.some((row) => row.at === at)) return change === null;
    const settle = (rows: readonly SavedMessage[]) =>
      rows.flatMap((row) => (row.at !== at ? [row] : change ? [{ ...row, ...change }] : []));
    const hadUnsent = this.hasUnsent;
    const kept = settle(this.#state.kept);
    if (this.#changed(current)) {
      const others = { ...saved, kept: settle(saved.kept) };
      const next = others.kept.length || hasMessage(others) ? others : null;
      if (writeDraft(this.#place, next, undefined, saved).raw === undefined) return false;
    } else {
      const next = toSave({ ...this.#state, kept }, this.#project);
      const written = writeDraft(this.#place, next, undefined, saved);
      if (written.raw === undefined) return false;
      this.#recordSave(next, written);
    }
    this.#state = { ...this.#state, kept };
    this.#notify(hadUnsent);
    return true;
  }

  removeKept(message: SavedMessage) {
    const before = this.#stored;
    if (!this.#changeKept(this.#state.kept.filter((row) => row !== message))) return false;
    if (before && before.length > mostSavedCharacters)
      this.#removed.set(message, { before, after: this.#stored });
    return true;
  }

  restoreKept(message: SavedMessage) {
    const { kept } = this.#state;
    if (kept.length >= mostKept) {
      this.#updateBeside({ failure: this.#startsSessions ? startsFullText : keptFullText });
      return false;
    }
    const restored = this.#changeKept(
      [...kept, message].sort((a, b) => b.at - a.at),
      undefined,
      message,
    );
    if (restored) this.#removed.delete(message);
    return restored;
  }

  #changeKept(
    kept: readonly SavedMessage[],
    change?: Partial<DraftState>,
    undo?: SavedMessage,
    project = this.#project,
  ) {
    const place = this.#place;
    if (!place) return false;
    const current = readDraft(place);
    if (this.#changed(current)) {
      if (hideKeys(this.#state.text) !== this.#state.text) {
        this.#join(current.saved);
        this.#stored = current.raw;
        this.#revision = {};
      } else this.follow();
      this.#updateBeside({ failure: "The message changed in another window. Try again." });
      return false;
    }
    const next = toSave({ ...this.#state, ...change, kept }, project);
    const written = writeDraft(place, next, undo && this.#removed.get(undo), current.saved);
    if (written.raw === undefined) {
      this.#updateBeside({ failure: this.#startsSessions ? startsUnsavedText : keptUnsavedText });
      return false;
    }
    this.#project = project;
    this.#recordSave(next, written);
    if (change) this.update({ ...change, kept });
    else this.#updateBeside({ kept });
    return true;
  }

  remove(chip: Chip) {
    if (chip.state === "uploading") chip.controller.abort();
    this.update({ chips: this.#state.chips.filter((other) => other !== chip) });
  }

  moveFilesTo(box: Draft, sent: ReadonlySet<string>) {
    const chips = this.#state.chips.filter(
      (chip) => (chip.state === "ready" && !sent.has(chip.file.id)) || chip.state === "uploading",
    );
    if (!chips.length) return;
    this.#uploadsTo = box;
    this.update({ chips: this.#state.chips.filter((chip) => !chips.includes(chip)) });
    box.update({ chips: bothChips(box.read().chips, chips) });
  }

  finish(chip: Chip, result: Exclude<Chip, { state: "uploading" }>) {
    this.follow();
    if (!this.#state.chips.includes(chip)) {
      this.#uploadsTo?.finish(chip, result);
      return;
    }
    const completed = {
      ...result,
      ...(chip.picture && { picture: chip.picture }),
      ...(chip.paste && { paste: chip.paste }),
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
      this.finish(chip, {
        state: "failed",
        file: chip.file,
        clip: chip.clip,
        message: appFailures.connection_lost,
      });
    }
  }
}

export const unsentReporters = new Set<(machine: string) => void>();

export function draftSessions(machine: string) {
  const sessions = new Set(savedOn(machine).map((place) => place.session));
  for (const [session, draft] of drafts.get(machine) ?? []) {
    if (draft.hasUnsent) sessions.add(session);
    else sessions.delete(session);
  }
  sessions.delete(newSessionKey);
  return new Set(
    [...sessions].map((key) => (key.startsWith(sideChatPrefix) ? sideChatParent(key) : key)),
  );
}

const drafts = new Map<string, Map<string, Draft>>();

export function hasUnsavedRecording() {
  for (const sessions of drafts.values())
    for (const draft of sessions.values())
      if (
        draft
          .read()
          .chips.some((chip) => chip.clip && (chip.state !== "ready" || draft.savingFailed))
      )
        return true;
  return false;
}

/** Keeps the open drafts in step with the other windows of the app. */
export function followDrafts() {
  return watchDrafts(({ machine, session }) => {
    const draft = drafts.get(machine)?.get(session);
    if (draft) draft.follow();
    else for (const report of unsentReporters) report(machine);
  });
}

export function machineOf(status: ConnectionStatus) {
  return status.source === "server" ? (status.state.machine ?? "") : "local";
}

export const changeLeftText = "That message is no longer waiting. Your version is in the box.";
export const unsavedText = "The message was not changed. Your version is in the box.";

export type KeptWhy = Pick<DraftState, "failure"> | Required<Pick<DraftState, "note">>;

export function editDraft(
  text: string,
  attachments: readonly Attachment[] = [],
  excerpts: readonly Excerpt[] = [],
) {
  const draft = new Draft();
  draft.update({ text, excerpts, chips: uploaded(attachments) });
  return draft;
}

export function keepEdit(
  draft: Draft,
  edit: Draft,
  original: string,
  why: KeptWhy,
  originalFiles: readonly Attachment[] = [],
) {
  const { text, chips } = edit.read();
  const current = draft.read();
  const words = text === original ? "" : text;
  const added = (chip: Chip) =>
    chip.paste &&
    !(chip.state === "ready" && originalFiles.some((file) => file.id === chip.file.id));
  const pastes = chips.filter(added);
  const all = joined(current.text, words, ...pastes.map((chip) => chip.paste?.text));
  if (!words && !pastes.length) return;
  if (tooLong(all, current.excerpts)) {
    const combined = joined(current.text, words);
    const separate = words && tooLong(combined, current.excerpts);
    edit.dropUploads();
    draft.update({
      text: separate ? current.text : combined,
      chips: [
        ...current.chips,
        ...(separate ? [pendingPaste(words)] : []),
        ...edit.read().chips.filter(added),
      ],
      failure: null,
      ...why,
    });
  } else draft.update({ text: all, failure: null, ...why });
}

/** Puts words after what stands in the box, and says why they are there. */
export function keepWords(draft: Draft, words: string, why: KeptWhy) {
  const { text } = draft.read();
  draft.update({ text: [text, words].filter(Boolean).join("\n"), failure: null, ...why });
}

function machineDrafts(machine: string) {
  let sessions = drafts.get(machine);
  if (!sessions) {
    sessions = new Map();
    drafts.set(machine, sessions);
  }
  return sessions;
}

export function draftFor(session: string, machine: string) {
  const sessions = machineDrafts(machine);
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

export function dropSessionDrafts(machine: string, session: string) {
  clearAnswers({ machine, session });
  dropDraft({ machine, session });
  const prefix = sideChatPrefix + session;
  const known = new Set([
    prefix,
    ...(drafts.get(machine)?.keys() ?? []),
    ...savedOn(machine).map((place) => place.session),
  ]);
  for (const key of known)
    if (key === prefix || key.startsWith(prefix + "\n")) dropDraft({ machine, session: key });
  writeUnsent({ machine, session }, []);
}

export function dropMissingDrafts(
  machine: string,
  sessions: ReadonlySet<string>,
  projects: ReadonlySet<string>,
) {
  for (const place of answerPlaces()) {
    if (place.machine !== machine || sessions.has(place.session)) continue;
    const project = savedAnswers(place)[0]?.project;
    if (project !== undefined && !projects.has(project)) clearAnswers(place);
  }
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
export function closeMachineDrafts(machine: string, keepUnstored = false) {
  dropMachineUploads(machine);
  const previous = drafts.get(machine);
  drafts.delete(machine);
  forgetCorrections(machine);
  if (!previous) return;
  for (const [session, draft] of previous) {
    if (draft.savingFailed) {
      if (keepUnstored) machineDrafts(machine).set(session, draft);
      else draft.detach();
      continue;
    }
    if (!keepUnstored) continue;
    const interrupted = draft
      .read()
      .chips.filter((chip) => chip.state === "failed" && (chip.clip || chip.paste));
    if (!interrupted.length) continue;
    const reopened = draftFor(session, machine);
    reopened.update({ chips: bothChips(interrupted, reopened.read().chips) });
  }
}

export function unsentMessageCount(machine: string) {
  const open = drafts.get(machine);
  const sessions = new Set(open?.keys());
  for (const place of savedOn(machine)) sessions.add(place.session);
  let count = 0;
  for (const session of sessions) {
    const draft = open?.get(session) ?? new Draft({ machine, session });
    const { question, kept } = draft.read();
    count += Number(draft.occupied) + Number(!!question) + kept.length;
  }
  for (const place of proofDrafts.places()) if (place.machine === machine) count++;
  for (const place of unsentPlaces())
    if (place.machine === machine) count += readUnsent(place).messages.length;
  return count;
}

export function deleteMachineDrafts(machine: string) {
  for (const draft of drafts.get(machine)?.values() ?? []) draft.detach();
  closeMachineDrafts(machine);
  for (const place of proofDrafts.places())
    if (place.machine === machine) proofDrafts.write(place, null);
  for (const place of answerPlaces()) if (place.machine === machine) clearAnswers(place);
  for (const place of savedOn(machine)) writeDraft(place, null);
  for (const place of unsentPlaces()) if (place.machine === machine) writeUnsent(place, []);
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
  for (const [machine, open] of drafts) {
    dropMachineUploads(machine);
    for (const draft of open.values()) draft.detach();
  }
  drafts.clear();
  forgetCorrections();
}

export function moveDraft(from: Draft, to: Draft, project: string) {
  const { text, command: sourceCommand, excerpts, chips, returnedOnArchive } = from.read();
  if (!text && !excerpts.length && !chips.length && !returnedOnArchive) return;
  const files = chips.filter((chip) => !chip.paste);
  const pasted = chips.flatMap((chip) => (chip.paste ? [chip.paste.text] : []));
  const current = to.read();
  const quotes = joinExcerpts(current.excerpts, excerpts);
  const words = joined(current.text, text, ...pasted);
  const command = current.text ? current.command : sourceCommand;
  const separate = tooLong(words, quotes, command);
  to.update(
    {
      text: separate ? joined(current.text, text) : words,
      command,
      excerpts: quotes,
      chips: separate
        ? [...current.chips, ...pasted.map((value) => pendingPaste(value))]
        : current.chips,
      returnedOnArchive: returnedOnArchive ?? current.returnedOnArchive,
      note: files.length
        ? (files.length === 1 ? files[0]!.file.name : files.length + " files") +
          " stayed in the draft on the other computer."
        : current.note,
    },
    undefined,
    project,
  );
  function finish() {
    for (const chip of chips) if (chip.paste && chip.state === "uploading") chip.controller.abort();
    from.update({
      text: "",
      excerpts: [],
      chips: files,
      replaces: undefined,
      ...(from.read().failure === archivedText && { failure: null }),
    });
  }
  if (!to.savingFailed) return finish();
  const source = from.revision;
  const destination = to.revision;
  const stop = to.subscribe(() => {
    if (to.savingFailed) return;
    stop();
    if (from.revision === source && to.revision === destination) finish();
  });
}
