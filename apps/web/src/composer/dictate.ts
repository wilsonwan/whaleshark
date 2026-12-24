import { begin } from "../update/current";
import { cloudProviders, type DictationModel } from "@whaleshark/protocol";
import {
  dictationMessage,
  providerNames,
  dictationShortcut,
  unavailableLines,
} from "../dictation/display";
import { busyMessage, record, type Recording, type SetupCode } from "../dictation/record";
import { watchSpeechChoice, type SpeechTarget } from "../dictation/place";
import type { Microphone } from "../dictation/microphone";
import type { DictationSource, WordList } from "../dictation/source";
import { type SessionSource, splitId } from "../sessions";
import { moveSpans, spanLimit, type Span } from "./spans";
import type { Draft, Insertion } from "./drafts";
import { movedSpeech, usedHere } from "../dictation";
import { startInBox } from "./ongoing";

export interface Active {
  kind: "listening" | "transcribing";
  recording: Recording;
  prepend: (text: string, spans: readonly Span[]) => Insertion | undefined;
  model: string;
  machine: string;
  source: DictationSource;
  since: number;
  /** Whether it hears a recording made before, not the microphone. */
  replay?: boolean;
  notice?: string;
  /** Where speech goes now, after another device changed it. */
  moved?: string;
  preview?: { committed: string; tentative: string };
  /** The text it started in and the part of it that the words replace. */
  selection: { text: string; start: number; end: number };
  /** Whether words of it are in the text. */
  written?: boolean;
  send?: { agent: string; run: () => void };
}

export type Bar =
  | Active
  | { kind: "downloading"; model: DictationModel; cancel: () => void; failure?: string }
  | {
      kind: "error";
      message: string;
      code?: SetupCode;
      cleanUp?: string;
      /** Connects the connection that dictation runs on. */
      connect?: () => void;
      outdated?: string;
      /** Offers to choose another place for dictation. */
      choose?: boolean;
    }
  | { kind: "missing"; message: string; download: () => void; choose: boolean }
  | {
      kind: "recording";
      since: number;
      /** Attaches the recording, and calls `send` once it is uploaded. */
      stop: (send?: () => void) => void;
      /** Whether it ended and goes out as soon as it is uploaded. */
      sending?: boolean;
      cancel: () => void;
      /** Says that another device chose to send recordings as they are. */
      moved?: string;
    }
  | { kind: "ready"; message: string };

/** Whether the microphone, or a download for it, is in use for the draft. */
export const micBusy = (bar: Bar | undefined) =>
  bar?.kind === "listening" ||
  bar?.kind === "transcribing" ||
  bar?.kind === "recording" ||
  bar?.kind === "downloading";

/** Whether the microphone is on for the draft, and not only a recording made before. */
export const hearsMicrophone = (
  bar: Bar | undefined,
): bar is Extract<Bar, { kind: "listening" | "recording" }> =>
  bar?.kind === "listening" || (bar?.kind === "recording" && !bar.sending);

/** Whether a message goes out as soon as what was said for it is ready. */
export const sendsWhenReady = (bar: Bar | undefined): boolean =>
  bar?.kind === "recording" ? !!bar.sending : !!bar && "send" in bar && !!bar.send;

export function activeRecording(draft: Draft) {
  const { dictation } = draft.read();
  return dictation?.kind === "listening" || dictation?.kind === "transcribing"
    ? dictation
    : undefined;
}

const failureText = (message: string, sending: boolean) =>
  sending ? `${/[.!?]$/.test(message) ? message : `${message}.`} Nothing was sent.` : message;

function error(draft: Draft, message: string, code?: SetupCode) {
  draft.update({ dictation: { kind: "error", message: dictationMessage(message), code } });
}

function offerDownload(
  draft: Draft,
  source: DictationSource,
  model: DictationModel,
  machine: string,
  choose: boolean,
) {
  draft.update({
    dictation: {
      kind: "missing",
      message: `${model.name} is not downloaded on ${machine}.`,
      download: () => download(draft, source, model),
      choose,
    },
  });
}

/** The terms of a project's word list, or none when they cannot be read. */
export function readTerms(list: WordList): Promise<{ term: string; heardAs: string[] }[]> {
  return new Promise((resolve) => {
    let stop: (() => void) | undefined;
    let done = false;
    const check = () => {
      const reply = list.snapshot();
      if (!reply || done) return;
      done = true;
      stop?.();
      resolve(reply.ok ? reply.value.terms.map(({ term, heardAs }) => ({ term, heardAs })) : []);
    };
    stop = list.subscribe(check);
    check();
    if (done) stop();
  });
}

function download(draft: Draft, source: DictationSource, model: DictationModel) {
  const { id } = model;
  let failure: string | undefined;
  let downloading = model.download.state === "downloading";
  const stopSource = source.subscribe(() => {
    const status = source.state();
    if (status.status === "unavailable") {
      unsubscribe();
      error(draft, unavailableLines[status.reason]);
      return;
    }
    const current = status.state.models.find((m) => m.id === id);
    if (current?.download.state === "downloading") {
      downloading = true;
      draft.update({ dictation: { kind: "downloading", model: current, cancel, failure } });
    } else if (current?.download.state === "ready") {
      unsubscribe();
      draft.update({
        dictation: { kind: "ready", message: `Ready. Press ${dictationShortcut} to dictate.` },
      });
    } else if (current?.download.state === "failed") {
      unsubscribe();
      error(draft, current.download.message);
    } else if (downloading) {
      unsubscribe();
      draft.update({ dictation: undefined });
    }
  });
  const stopChoice = watchSpeechChoice(() => {
    unsubscribe();
    if (draft.read().dictation?.kind === "downloading") draft.update({ dictation: undefined });
  });
  function unsubscribe() {
    stopSource();
    stopChoice();
  }
  function cancel() {
    void source.cancelDownload(id).then((reply) => {
      const current = draft.read().dictation;
      if (!reply.ok && current?.kind === "downloading" && current.cancel === cancel) {
        failure = dictationMessage(reply.failure.message);
        draft.update({ dictation: { ...current, failure } });
      }
    });
  }
  draft.update({ dictation: { kind: "downloading", model, cancel } });
  if (!downloading) {
    void source.download(id).then((reply) => {
      const current = draft.read().dictation;
      if (!reply.ok && current?.kind === "downloading" && current.cancel === cancel) {
        unsubscribe();
        error(draft, reply.failure.message);
      }
    });
  }
}

/** Sound to dictate from instead of the microphone, and what to do once it became text. */
export interface Replay {
  microphone: Microphone;
  transcribed: () => void;
}

/** Where dictated text goes, at its selection. */
export type SpokenField = Pick<
  HTMLTextAreaElement,
  "selectionStart" | "selectionEnd" | "scrollTop"
>;

/**
 * Dictates into the draft of the session `id`, whose own connection's dictation is `home`, where
 * `target` says.
 */
export function dictate(
  draft: Draft,
  target: SpeechTarget,
  home: DictationSource,
  sessions: SessionSource,
  id: string,
  field: SpokenField,
  newSession?: { project: string | null; agent: string | null },
  replay?: Replay,
) {
  const { text, dictation, taking } = draft.read();
  if (taking || micBusy(dictation)) return;
  if (!target.ok) {
    draft.update({
      dictation: {
        kind: "error",
        message: target.message,
        ...(target.connect && { connect: target.connect }),
        ...(target.outdated !== undefined && { outdated: target.outdated }),
        choose: true,
      },
    });
    return;
  }
  const { source, name: machine } = target;
  const elsewhere = source !== home;
  const status = source.state();
  if (status.status === "unavailable") return error(draft, unavailableLines[status.reason]);
  const { models, model } = status.state;
  const chosen = models.find((m) => m.id === model);
  const provider = target.engine ?? status.state.cloud?.provider ?? "local";
  if (provider === "local") {
    if (!chosen) return error(draft, unavailableLines.unreadable);
    if (chosen.download.state === "downloading") return download(draft, source, chosen);
    if (chosen.download.state !== "ready")
      return offerDownload(draft, source, chosen, machine, true);
  }
  const local = chosen?.name ?? "Local model";
  const label = provider === "local" ? local : `${providerNames[provider]} (cloud)`;
  if (status.state.dictating && !usedHere(source)) return error(draft, busyMessage(machine));
  const session = newSession ?? sessions.getState()?.sessions.find((item) => item.id === id);
  if (!session) return;
  const finished = begin("dictation");
  if (!finished) return;
  const { agent, project } = session;
  const detached = new Set<number>();
  const pieces = new Map<number, { text: string; revised: boolean }>();
  let insertion = {
    original: text,
    originalSpans: draft.read().spans,
    start: field.selectionStart,
    end: field.selectionEnd,
    caret: field.selectionStart,
    scroll: field.scrollTop,
  };
  let separator = "";
  let nextPiece = 0;
  let expected = text;
  let changedDuringSend = false;
  let understood = false;
  const unsubscribe = sessions.subscribe((change) => {
    const send = activeRecording(draft)?.send;
    if (send && change.sessions.some((row) => row.id === id && row.agent !== send.agent))
      changedDuringSend = true;
    if (
      change.removedSessions.includes(id) ||
      change.sessions.some((s) => s.id === id && s.archivedAt !== null)
    )
      changedDuringSend = true;
  });

  function update(change: Partial<Active>) {
    const active = activeRecording(draft);
    if (active?.recording === recording) draft.update({ dictation: { ...active, ...change } });
  }

  function prepend(text: string, spans: readonly Span[]) {
    if (draft.read().text !== expected || !pieces.size) return;
    const prefix = insertion.original ? text + "\n" : text;
    if (!insertion.original) separator = "\n";
    const shift = prefix.length;
    expected = text + "\n" + expected;
    insertion = {
      ...insertion,
      original: prefix + insertion.original,
      originalSpans: [...spans, ...moveSpans(insertion.originalSpans, 0, 0, shift, false)].slice(
        -spanLimit,
      ),
      start: insertion.start + shift,
      end: insertion.end + shift,
      caret: insertion.caret + text.length + 1,
    };
    return insertion;
  }

  const write = (number: number, textPiece: string, revised: boolean) => {
    if (textPiece.trim()) understood = true;
    if (detached.has(number)) return;
    const previous = pieces.get(number);
    if (revised ? !previous || previous.revised : previous) return;
    const current = draft.read();
    if (current.text !== expected) {
      if (revised) return;
      const at = current.text.length;
      insertion = {
        original: current.text,
        originalSpans: current.spans,
        start: at,
        end: at,
        caret: at,
        scroll: insertion.scroll,
      };
      separator = "";
      for (const piece of pieces.keys()) detached.add(piece);
      pieces.clear();
    }
    nextPiece = Math.max(nextPiece, number + 1);
    pieces.set(number, { text: textPiece.replace(/\p{Cc}/gu, " "), revised });
    let before = insertion.original.slice(0, insertion.start) + separator;
    const after = insertion.original.slice(insertion.end);
    const space = after && !/^[\s\p{P}]/u.test(after) ? " " : "";
    const inserted: Span[] = [];
    for (const { text: piece } of pieces.values()) {
      if (before && !/\s$/u.test(before) && !/^[\s\p{P}]/u.test(piece)) before += " ";
      const start = before.length;
      before += piece;
      inserted.push({ start, end: before.length, original: piece });
    }
    insertion = { ...insertion, caret: before.length };
    expected = before + space + after;
    const moved = moveSpans(
      insertion.originalSpans,
      insertion.start,
      insertion.end,
      before.length + space.length - insertion.start,
      false,
    );
    draft.update({ text: expected, insertion, spans: [...moved, ...inserted].slice(-spanLimit) });
    update({ written: true, ...(!revised && { preview: undefined }) });
  };

  const projectId = project && (sessions.forMachine ? splitId(project)!.id : project);
  const engine = target.engine && { engine: target.engine };
  const ongoing = startInBox({
    draft,
    sessions,
    session: id,
    dictation: source,
    finish: () => recording.finish(),
  });
  const recording = record(source, {
    machine,
    ...(ongoing.ready && { ready: ongoing.ready }),
    ...(!replay && { sound: ongoing.sound }),
    ...(replay && { microphone: replay.microphone }),
    params:
      elsewhere && projectId && engine
        ? readTerms(home.wordList(projectId)).then((terms) => ({
            ...(agent && { agent }),
            ...engine,
            ...(terms.length && { terms }),
          }))
        : {
            ...(agent && { agent }),
            ...(projectId && !elsewhere && { project: projectId }),
            ...engine,
          },
    started: (id) => {
      const actual = cloudProviders.find((p) => id === `cloud.${p}`);
      update({
        model: actual
          ? `${providerNames[actual]} (cloud)`
          : (models.find((m) => m.id === id)?.name ?? local),
      });
    },
    notice: (text) => update({ model: local, notice: text && dictationMessage(text) }),
    preview: (committed, tentative) =>
      update({ preview: committed || tentative ? { committed, tentative } : undefined }),
    text: write,
    transcribing: () => update({ kind: "transcribing" }),
    missing: (message) => {
      finished();
      unsubscribe();
      const latest = source.state();
      const selected =
        latest.status === "available" &&
        latest.state.models.find((m) => m.id === latest.state.model);
      if (latest.status === "unavailable") error(draft, unavailableLines[latest.reason]);
      else if (provider !== "local") error(draft, message);
      else if (!selected) error(draft, unavailableLines.unreadable);
      else offerDownload(draft, source, selected, machine, true);
      ongoing.end();
    },
    ended: (reason, message, code, cleanUp) => {
      finished();
      unsubscribe();
      const { send, preview } = activeRecording(draft) ?? {};
      if (reason === "error") {
        const heard = preview && (preview.committed + preview.tentative).trim();
        if (heard) write(nextPiece, heard, false);
        draft.update({
          dictation: {
            kind: "error",
            message: failureText(dictationMessage(message ?? "Dictation failed."), !!send),
            code,
            cleanUp: cleanUp && dictationMessage(cleanUp),
          },
        });
      } else {
        const unsent = !send
          ? undefined
          : changedDuringSend
            ? "The session changed, so nothing was sent."
            : !understood
              ? "Nothing was understood, so nothing was sent."
              : undefined;
        const problem = reason === "finished" ? (unsent ?? cleanUp) : cleanUp;
        if (problem) error(draft, problem);
        else draft.update({ dictation: undefined });
        if (reason === "finished") replay?.transcribed();
        if (reason === "finished" && !unsent) send?.run();
      }
      ongoing.end();
    },
  });
  const moved = movedSpeech({ ...target, engine: provider }, !elsewhere);
  draft.update({
    dictation: {
      kind: "listening",
      recording,
      prepend,
      machine,
      source,
      model: label,
      since: Date.now(),
      selection: { text, start: field.selectionStart, end: field.selectionEnd },
      ...(replay && { replay: true }),
      ...(moved && { moved }),
    },
  });
}

/** Sends once what the microphone hears for the draft is written or attached, or at once. */
export function finishBeforeSend(draft: Draft, agent: string, send: () => void) {
  const { dictation } = draft.read();
  if (dictation?.kind === "recording") return dictation.stop(send);
  const active = activeRecording(draft);
  if (!active) return send();
  if (active.send) return;
  draft.update({ dictation: { ...active, send: { agent, run: send } } });
  active.recording.finish();
}
