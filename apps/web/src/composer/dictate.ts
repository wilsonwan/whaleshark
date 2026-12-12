import type { DictationModel } from "@whaleshark/protocol";
import { dictationShortcut, unavailableLines } from "../dictation/display";
import { busyMessage, record, type Recording } from "../dictation/record";
import type { DictationSource } from "../dictation/source";
import type { SessionSource } from "../sessions/data";
import type { Draft } from "./drafts";

interface Active {
  kind: "listening" | "transcribing";
  recording: Recording;
  model: string;
  machine: string;
  since: number;
  preview?: { committed: string; tentative: string };
  send?: () => void;
}

export type Bar =
  | Active
  | { kind: "downloading"; model: DictationModel; cancel: () => void }
  | { kind: "error" | "ready"; message: string };

export function activeRecording(draft: Draft) {
  const { dictation } = draft.read();
  return dictation?.kind === "listening" || dictation?.kind === "transcribing"
    ? dictation
    : undefined;
}

function error(draft: Draft, message: string) {
  draft.update({ dictation: { kind: "error", message } });
}

function download(draft: Draft, source: DictationSource, model: DictationModel) {
  const { id } = model;
  let downloading = model.download.state === "downloading";
  const unsubscribe = source.subscribe(() => {
    const status = source.state();
    if (status.status === "unavailable") {
      unsubscribe();
      error(draft, unavailableLines[status.reason]);
      return;
    }
    const current = status.state.models.find((m) => m.id === id);
    if (current?.download.state === "downloading") {
      downloading = true;
      draft.update({ dictation: { kind: "downloading", model: current, cancel } });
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
  function cancel() {
    unsubscribe();
    draft.update({ dictation: undefined });
    void source.cancelDownload(id);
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

export function dictate(
  draft: Draft,
  source: DictationSource,
  sessions: SessionSource,
  id: string,
  machine: string,
  field: HTMLTextAreaElement,
) {
  const { text, dictation, taking } = draft.read();
  if (taking || dictation?.kind === "downloading" || activeRecording(draft)) return;
  const status = source.state();
  if (status.status === "unavailable") {
    const { reason } = status;
    error(
      draft,
      reason === "not-connected"
        ? `Dictation needs a connection to ${machine}`
        : reason === "no-dictation"
          ? "This server has no dictation"
          : unavailableLines[reason],
    );
    return;
  }
  const { models, model } = status.state;
  const chosen = models.find((m) => m.id === model);
  if (!chosen) return error(draft, unavailableLines.unreadable);
  if (chosen.download.state !== "ready") return download(draft, source, chosen);
  if (status.state.dictating) return error(draft, busyMessage(machine));
  const start = field.selectionStart;
  const end = field.selectionEnd;
  let before = text.slice(0, start);
  const after = text.slice(end);
  const space = after && !/^[\s\p{P}]/u.test(after) ? " " : "";
  const scroll = field.scrollTop;
  const unsubscribe = sessions.subscribe((change) => {
    if (
      change.removedSessions.includes(id) ||
      change.sessions.some((s) => s.id === id && s.archivedAt !== null)
    )
      recording.cancel();
  });

  function update(change: Partial<Active>) {
    const active = activeRecording(draft);
    if (active) draft.update({ dictation: { ...active, ...change } });
  }

  const recording = record(source, {
    machine,
    started: (model) => update({ model: models.find((m) => m.id === model)?.name ?? chosen.name }),
    preview: (committed, tentative) =>
      update({ preview: committed || tentative ? { committed, tentative } : undefined }),
    text: (textPiece) => {
      const piece = textPiece.replace(/\p{Cc}/gu, " ");
      if (before && !/\s$/u.test(before) && !/^[\s\p{P}]/u.test(piece)) before += " ";
      before += piece;
      const next = before + space + after;
      draft.update({
        text: next,
        failure: null,
        insertion: { original: text, start, end, caret: before.length, scroll },
      });
      update({ preview: undefined });
    },
    transcribing: () => update({ kind: "transcribing" }),
    missing: () => {
      unsubscribe();
      download(draft, source, chosen);
    },
    ended: (reason, message) => {
      unsubscribe();
      const send = activeRecording(draft)?.send;
      if (reason === "error") error(draft, message ?? "Dictation failed.");
      else {
        draft.update({ dictation: undefined });
        if (reason === "finished" && draft.read().text.trim()) send?.();
      }
    },
  });
  draft.update({
    dictation: { kind: "listening", recording, machine, model: chosen.name, since: Date.now() },
  });
}

export function finishBeforeSend(draft: Draft, send: () => void) {
  const active = activeRecording(draft);
  if (!active) return send();
  if (active.send) return;
  draft.update({ dictation: { ...active, send } });
  active.recording.finish();
}
