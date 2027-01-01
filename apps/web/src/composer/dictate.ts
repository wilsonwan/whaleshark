import { begin } from "../update/current";
import { cloudProviders } from "@whaleshark/protocol";
import { dictationMessage, providerNames, unavailableLines } from "../dictation/display";
import {
  busyMessage,
  dictationParams,
  record,
  type Recording,
  type SetupCode,
} from "../dictation/record";
import type { SpeechTarget } from "../dictation/place";
import type { Microphone } from "../dictation/microphone";
import type { DictationSource } from "../dictation/source";
import { localMachine } from "../machines";
import { type SessionSource, splitId } from "../sessions";
import { openFirstTalk } from "../shell";
import { readSavedSetting } from "../saved-settings";
import type { Span } from "./spans";
import type { Draft, Insertion } from "./drafts";
import { movedSpeech, usedHere } from "../dictation";
import { spokenDraft } from "./spoken-draft";
import { afterComposition, startInBox } from "./ongoing";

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
  skipCleanUp?: () => void;
  /** Where speech goes now, after another device changed it. */
  moved?: string;
  preview?: { piece: number; committed: string; tentative: string };
  send?: { agent: string; run: () => void };
}

export type Bar =
  | Active
  | {
      kind: "error";
      message: string;
      code?: SetupCode;
      cleanUp?: string;
      retrySession?: string;
      outdated?: string;
      /** Offers to choose another place for dictation. */
      choose?: boolean;
    }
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
    };

/** Whether the microphone is in use for the draft. */
export const micBusy = (bar: Bar | undefined) =>
  bar?.kind === "listening" || bar?.kind === "transcribing" || bar?.kind === "recording";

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

/** Sound to dictate from instead of the microphone, and what to do once it became text. */
export interface Replay {
  microphone: Microphone;
  transcribed: (words: { text: string; insertion: Insertion; spans: readonly Span[] }) => void;
}

/**
 * Dictates into the draft of the session `id`, whose own connection's dictation is `home`, where
 * `target` says. Without a speech model there it first asks for one.
 */
export function dictate(
  draft: Draft,
  target: SpeechTarget,
  home: DictationSource,
  sessions: SessionSource,
  id: string,
  field: HTMLTextAreaElement,
  newSession?: { project: string | null; agent: string | null },
  replay?: Replay,
) {
  const { dictation, taking } = draft.read();
  if (!readSavedSetting("dictation.enabled") || taking || micBusy(dictation)) return;
  if (!target.ok) {
    draft.update({
      dictation: {
        kind: "error",
        message: target.message,
        ...(target.session !== undefined && { retrySession: target.session }),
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
  const getModel = () => {
    draft.update({ dictation: undefined });
    openFirstTalk({
      kind: "dictation",
      machine: sessions.machineId ?? localMachine,
      target,
      model: true,
      voice: null,
      start: (now) => dictate(draft, now, home, sessions, id, field, newSession, replay),
    });
  };
  const { models, model } = status.state;
  const chosen = models.find((m) => m.id === model);
  const provider = target.engine ?? status.state.cloud?.provider ?? "local";
  if (provider === "local") {
    if (!chosen) return error(draft, unavailableLines.unreadable);
    if (chosen.download.state !== "ready") return getModel();
  }
  const local = chosen?.name ?? "Local model";
  const label = provider === "local" ? local : `${providerNames[provider]} (cloud)`;
  if (status.state.dictating && !usedHere(source)) return error(draft, busyMessage(machine));
  const session = newSession ?? sessions.getState()?.sessions.find((item) => item.id === id);
  if (!session) return;
  const finished = begin("dictation");
  if (!finished) return;
  const { agent, project } = session;
  const words = spokenDraft(draft, field);
  const replayed = new Map<number, string>();
  const revisedReplay = new Set<number>();
  let cancelled = false;
  let changedDuringSend = false;
  let understood = false;
  const unsubscribe = sessions.subscribe((change) => {
    const send = activeRecording(draft)?.send;
    if (
      change.removedSessions.includes(id) ||
      change.sessions.some(
        (row) =>
          row.id === id &&
          (row.archivedAt !== null ||
            (send && (row.agent !== send.agent || row.project !== project))),
      )
    )
      changedDuringSend = true;
  });

  function update(change: Partial<Active>) {
    const active = activeRecording(draft);
    if (active?.recording === recording) draft.update({ dictation: { ...active, ...change } });
  }

  function write(piece: number, text: string, revised: boolean) {
    if (cancelled) return;
    if (replay) {
      if (revised) {
        if (!replayed.has(piece) || revisedReplay.has(piece)) return;
        revisedReplay.add(piece);
      } else if (replayed.has(piece)) return;
      replayed.set(piece, text);
      return;
    }
    if (words.write(piece, text, revised)) understood = true;
    else if (words.failure()) recording.finish();
    if (activeRecording(draft)?.preview?.piece === piece) update({ preview: undefined });
  }

  const projectId = project && (sessions.forMachine ? splitId(project)!.id : project);
  const ongoing = startInBox({
    draft,
    sessions,
    session: id,
    dictation: source,
    finish: () => recording.finish(),
    keep: () => {
      if (activeRecording(draft)?.send) update({ send: undefined });
      recording.finish();
    },
    cancel: () => recording.cancel(),
  });
  const recording: Recording = {
    finish: () => capture.finish(),
    cancel: () => {
      cancelled = true;
      capture.cancel();
    },
  };
  const capture = record(source, {
    machine,
    ...(ongoing.ready && { ready: ongoing.ready }),
    ...(!replay && { sound: ongoing.sound }),
    ...(replay && { microphone: replay.microphone }),
    params: dictationParams(
      home,
      target,
      projectId,
      agent,
      !replay && status.state.cleanUp && status.state.cleanUpInstructions !== undefined
        ? {
            before: Array.from(field.value.slice(0, field.selectionStart)).slice(-250).join(""),
            after: Array.from(field.value.slice(field.selectionEnd)).slice(0, 250).join(""),
          }
        : undefined,
    ),
    cleaning: (skipCleanUp) => update({ kind: "transcribing", skipCleanUp, preview: undefined }),
    replacement: (text) =>
      afterComposition(draft, () => {
        if (!cancelled) words.replaceAll(text);
      }),
    started: (id) => {
      const actual = cloudProviders.find((p) => id === `cloud.${p}`);
      update({
        model: actual
          ? `${providerNames[actual]} (cloud)`
          : (models.find((m) => m.id === id)?.name ?? local),
      });
    },
    notice: (text) => update({ model: local, notice: text && dictationMessage(text) }),
    preview: (committed, tentative, piece) => {
      if (!replay && !words.seen(piece))
        update({ preview: committed || tentative ? { piece, committed, tentative } : undefined });
    },
    text: (piece, text, revised) => afterComposition(draft, () => write(piece, text, revised)),
    transcribing: () => update({ kind: "transcribing" }),
    missing: (message) => {
      words.stop();
      finished();
      unsubscribe();
      const latest = source.state();
      const selected =
        latest.status === "available" &&
        latest.state.models.find((m) => m.id === latest.state.model);
      if (latest.status === "unavailable") error(draft, unavailableLines[latest.reason]);
      else if (provider !== "local") error(draft, message);
      else if (!selected) error(draft, unavailableLines.unreadable);
      else getModel();
      ongoing.end();
    },
    ended: (reason, message, code, cleanUp) =>
      afterComposition(draft, () => {
        finished();
        unsubscribe();
        words.stop();
        const { send, preview } = activeRecording(draft) ?? {};
        if (cancelled || reason === "cancelled") {
          if (cancelled) words.cancel();
          draft.update({ dictation: undefined });
        } else if (reason === "error") {
          const heard = preview && (preview.committed + preview.tentative).trim();
          if (preview && heard) write(preview.piece, heard, false);
          draft.update({
            dictation: {
              kind: "error",
              message: failureText(dictationMessage(message ?? "Dictation failed."), !!send),
              code,
              cleanUp: cleanUp && dictationMessage(cleanUp),
            },
          });
        } else {
          const converted = replay && words.append(replayed.values());
          const problem = words.failure();
          const unsent = problem
            ? failureText(problem, !!send)
            : send && changedDuringSend
              ? "The session changed, so nothing was sent."
              : !understood && !converted
                ? send
                  ? "Nothing was understood, so nothing was sent."
                  : "No speech was recognised."
                : undefined;
          const notice = unsent ?? cleanUp;
          if (notice) error(draft, notice);
          else draft.update({ dictation: undefined });
          if (converted) replay?.transcribed(converted);
          if (!unsent) send?.run();
        }
        ongoing.end();
      }),
  });
  const moved = movedSpeech({ ...target, engine: provider }, !elsewhere);
  draft.update({
    dictation: {
      kind: "listening",
      recording,
      prepend: words.prepend,
      machine,
      source,
      model: label,
      since: Date.now(),
      ...(replay && { replay: true }),
      ...(moved && { moved }),
    },
  });
}

const comments = new WeakMap<Draft, Draft>();

/** Lets the message of a draft wait for what is spoken into a comment that goes out with it. */
export function waitForComment(draft: Draft, comment: Draft) {
  comments.set(draft, comment);
}

/** Sends once what the microphone hears for the draft is written or attached, or at once. */
export function finishBeforeSend(draft: Draft, agent: string, send: () => void) {
  const comment = comments.get(draft);
  if (comment && activeRecording(comment))
    return finishBeforeSend(comment, agent, () => finishBeforeSend(draft, agent, send));
  const { dictation } = draft.read();
  if (dictation?.kind === "recording") return dictation.stop(send);
  const active = activeRecording(draft);
  if (!active) return send();
  if (active.send) return;
  draft.update({ dictation: { ...active, send: { agent, run: send } } });
  active.recording.finish();
}
