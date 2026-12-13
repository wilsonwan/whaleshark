import { cloudProviders, type DictationModel } from "@whaleshark/protocol";
import {
  dictationMessage,
  providerNames,
  dictationShortcut,
  unavailableLines,
} from "../dictation/display";
import { busyMessage, record, type Recording, type SetupCode } from "../dictation/record";
import type { DictationSource } from "../dictation/source";
import type { SessionSource } from "../sessions/data";
import { splitId } from "../sessions/whole-id";
import { moveSpans, spanLimit, type Span } from "./spans";
import type { Draft } from "./drafts";

interface Active {
  kind: "listening" | "transcribing";
  recording: Recording;
  model: string;
  machine: string;
  since: number;
  notice?: string;
  preview?: { committed: string; tentative: string };
  send?: { agent: string; run: () => void };
}

export type Bar =
  | Active
  | { kind: "downloading"; model: DictationModel; cancel: () => void; failure?: string }
  | { kind: "error"; message: string; code?: SetupCode; cleanUp?: string }
  | { kind: "ready"; message: string };

export function activeRecording(draft: Draft) {
  const { dictation } = draft.read();
  return dictation?.kind === "listening" || dictation?.kind === "transcribing"
    ? dictation
    : undefined;
}

function error(draft: Draft, message: string, code?: SetupCode) {
  draft.update({ dictation: { kind: "error", message: dictationMessage(message), code } });
}

function download(draft: Draft, source: DictationSource, model: DictationModel) {
  const { id } = model;
  let failure: string | undefined;
  let downloading = model.download.state === "downloading";
  const unsubscribe = source.subscribe(() => {
    const status = source.state();
    if (status.status === "unavailable") {
      unsubscribe();
      error(draft, unavailableLines[status.reason]);
      return;
    }
    if (status.state.cloud && status.state.cloud.provider !== "local") {
      unsubscribe();
      draft.update({ dictation: undefined });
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
  const provider = status.state.cloud?.provider ?? "local";
  if (provider === "local") {
    if (!chosen) return error(draft, unavailableLines.unreadable);
    if (chosen.download.state !== "ready") return download(draft, source, chosen);
  }
  const local = chosen?.name ?? "Local model";
  const label = provider === "local" ? local : `${providerNames[provider]} (cloud)`;
  if (status.state.dictating) return error(draft, busyMessage(machine));
  const session = sessions.getState()?.sessions.find((item) => item.id === id);
  if (!session) return;
  const { agent, project } = session;
  const pieces = new Map<number, { text: string; revised: boolean }>();
  let originalSpans = draft.read().spans;
  let insertion = {
    original: text,
    start: field.selectionStart,
    end: field.selectionEnd,
    caret: field.selectionStart,
    scroll: field.scrollTop,
  };
  let expected = text;
  let changedDuringSend = false;
  const unsubscribe = sessions.subscribe((change) => {
    const send = activeRecording(draft)?.send;
    if (send && change.sessions.some((row) => row.id === id && row.agent !== send.agent))
      changedDuringSend = true;
    if (
      change.removedSessions.includes(id) ||
      change.sessions.some((s) => s.id === id && s.archivedAt !== null)
    )
      recording.cancel();
  });

  function update(change: Partial<Active>) {
    const active = activeRecording(draft);
    if (active?.recording === recording) draft.update({ dictation: { ...active, ...change } });
  }

  const recording = record(source, {
    machine,
    params: { agent, project: sessions.forMachine ? splitId(project)!.id : project },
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
    text: (number, textPiece, revised) => {
      const previous = pieces.get(number);
      if (revised ? !previous || previous.revised : previous) return;
      const current = draft.read();
      if (current.text !== expected) {
        if (revised) return;
        const at = current.text.length;
        insertion = {
          original: current.text,
          start: at,
          end: at,
          caret: at,
          scroll: insertion.scroll,
        };
        originalSpans = current.spans;
        pieces.clear();
      }
      pieces.set(number, { text: textPiece.replace(/\p{Cc}/gu, " "), revised });
      let before = insertion.original.slice(0, insertion.start);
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
        originalSpans,
        insertion.start,
        insertion.end,
        before.length + space.length - insertion.start,
        false,
      );
      draft.update({ text: expected, insertion, spans: [...moved, ...inserted].slice(-spanLimit) });
      if (!revised) update({ preview: undefined });
    },
    transcribing: () => update({ kind: "transcribing" }),
    missing: (message) => {
      unsubscribe();
      const latest = source.state();
      if (latest.status === "unavailable") return error(draft, unavailableLines[latest.reason]);
      if (provider !== "local" || (latest.state.cloud && latest.state.cloud.provider !== "local"))
        return error(draft, message);
      const selected = latest.state.models.find((m) => m.id === latest.state.model);
      if (!selected) return error(draft, unavailableLines.unreadable);
      download(draft, source, selected);
    },
    ended: (reason, message, code, cleanUp) => {
      unsubscribe();
      const send = activeRecording(draft)?.send;
      if (reason === "error")
        draft.update({
          dictation: {
            kind: "error",
            message: dictationMessage(message ?? "Dictation failed."),
            code,
            cleanUp: cleanUp && dictationMessage(cleanUp),
          },
        });
      else {
        if (cleanUp) error(draft, cleanUp);
        else draft.update({ dictation: undefined });
        if (
          reason === "finished" &&
          !changedDuringSend &&
          send?.agent === agent &&
          draft.read().text.trim()
        )
          send.run();
      }
    },
  });
  draft.update({
    dictation: { kind: "listening", recording, machine, model: label, since: Date.now() },
  });
}

export function finishBeforeSend(draft: Draft, agent: string, send: () => void) {
  const active = activeRecording(draft);
  if (!active) return send();
  if (active.send) return;
  draft.update({ dictation: { ...active, send: { agent, run: send } } });
  active.recording.finish();
}
