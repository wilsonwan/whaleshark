import { LimitStop } from "../usage/LimitStop";
import { quotedReply } from "./quote";
import { maxMessageLength, type Attachment } from "@whaleshark/protocol";
import { Mic, Square } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { commandById, runCommand } from "../commands/registry";
import { dictationShortcut } from "../dictation/display";
import { type HeldShortcut, registerDictation, toggleDictation } from "../dictation/shortcut";
import { useSpeechTarget } from "../dictation/place";
import { useDictationSource } from "../dictation/source";
import { localMachine } from "../desktop/server";
import { useNoticeMachine } from "../machines/name";
import { activeRecording, dictate, finishBeforeSend, micBusy } from "./dictate";
import { useHearing } from "./hearing";
import { DeafNotice } from "./DeafNotice";
import { recordClip, stopRecording, turnIntoText } from "./recording";
import { DictationBar } from "./DictationBar";
import { useCapabilities } from "../new-session/agents";
import { agentRunning, openedSession } from "../sessions/current";
import {
  useConnection,
  useSource,
  useSourceState,
  type Delivery,
  type QueueEntry,
} from "../sessions/data";
import type { Session } from "../sessions/model";
import { IconButton } from "../ui/IconButton";
import { splitId } from "../sessions/whole-id";
import { learn } from "./learning";
import { corrections, spanLimit, type Span } from "./spans";
import { Suggestion } from "./Suggestion";
import { dismissPrediction, predictionOf, usePredictionDismissals } from "./prediction";
import {
  isCurrentDraft,
  machineOf,
  readyFiles,
  uploaded,
  usableChips,
  useDraft,
  type Outgoing,
} from "./drafts";
import { blockedBy } from "./attachments";
import { worktreeBlock } from "./worktree-block";
import { MessageField, SendButton, type SendLabel } from "./MessageField";
import { useQueue } from "./queue";
import { families, runningBelow } from "../sessions/subagents";
import { StopDialog } from "./StopDialog";
import {
  ConversationButton,
  ConversationPanel,
  conversationSession,
  useConversationSession,
} from "../conversation/VoiceConversation";
import { QueueList } from "./QueueList";
import { readSavedSetting, useSavedSetting } from "../saved-settings/store";

/** The text as sent: spaces and line breaks trimmed from both ends. */
export const messageText = (text: string) => text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");

const sendLabels: Record<Delivery, SendLabel> = { start: "Send", steer: "Steer", queue: "Queue" };

/**
  Enter sends and Shift+Enter starts a new line. While the agent runs, Enter steers the turn
  when the agent can be steered and queues the message otherwise, Alt+Enter always queues, and
  the button at the right end stops the agent. What the user typed and has not sent is kept per
  session.
*/
export function Composer({ session, onSent }: { session: Session; onSent: () => void }) {
  const source = useSource();
  const { draft, machine, text, chips, taking, dictation } = useDraft(session.id, session.project);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const caretAtEnd = useRef(false);
  const id = session.id;
  const voice = useDictationSource();
  const speech = useSpeechTarget(source.machineId ?? localMachine);
  const connection = useConnection();
  const fallback = useNoticeMachine(connection.source === "server" ? connection.state : undefined);
  const offline = !!source.forMachine && connection.source === "server" && !connection.live;
  const archived = session.archivedAt !== null;
  const active = activeRecording(draft);
  const sending = !!active?.send;
  const held = useRef<HeldShortcut | undefined>(undefined);
  const agentCapabilities = useCapabilities(source, session.agent);
  const hearing = useHearing(source, session.agent, session.model, agentCapabilities);
  const capabilities = { ...agentCapabilities, audio: hearing.hears };
  const [sendsRecordings] = useSavedSetting("dictation.sendRecordings");
  const recordsAsIs = sendsRecordings && hearing.hears;
  const hears = useRef(hearing.hears);
  hears.current = hearing.hears;
  useLayoutEffect(() => {
    if (archived || offline) return;
    return registerDictation(
      held,
      () => {
        if (conversationSession() === id) return;
        if (readSavedSetting("dictation.sendRecordings") && hears.current)
          return recordClip(draft, voice, source);
        if (field.current) {
          field.current.focus();
          dictate(draft, speech(), voice, source, id, field.current);
        }
      },
      () => {
        const kind = draft.read().dictation?.kind;
        return kind === "listening" || kind === "recording";
      },
      () => stopRecording(draft, "finish"),
      () => stopRecording(draft, "cancel"),
    );
  }, [draft, voice, speech, source, id, archived, offline]);
  useLayoutEffect(
    () => () => {
      held.current = undefined;
      stopRecording(draft, "finish");
    },
    [draft],
  );
  const running = agentRunning(session);
  const conversing = useConversationSession() === id;
  const children = runningBelow(families(useSourceState()?.sessions), id);
  const message = messageText(text);
  const blocked = worktreeBlock(session);
  const canSend = () => {
    const current = source.getState()?.sessions.find((item) => item.id === id);
    return (
      current?.agent === session.agent &&
      isCurrentDraft(machine, id, draft) &&
      machineOf(source.getConnection()) === machine &&
      (!current.worktree || current.worktree.state === "ready")
    );
  };
  const reason = offline
    ? fallback.name + " is not connected"
    : (blocked ??
      (dictation?.kind === "recording"
        ? "Stop the recording to attach it."
        : (blockedBy(chips, capabilities) ??
          (!message && !usableChips(chips).length ? "Write a message" : undefined))));
  const deafChip = hearing.hears ? undefined : chips.find((chip) => chip.file.kind === "audio");
  const { entries, failure: queueFailure } = useQueue(session);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const inFlight = useRef(new Set<string>());
  const unqueuing = useRef(new Set<string>());
  const listed = useRef(entries);
  listed.current = entries;

  const showPending = () => setPending(new Set(inFlight.current));

  useEffect(() => {
    const ids = new Set(entries.map((entry) => entry.id));
    let gone = false;
    for (const taken of inFlight.current) {
      if (!ids.has(taken) && !unqueuing.current.has(taken)) {
        inFlight.current.delete(taken);
        gone = true;
      }
    }
    if (gone) showPending();
  }, [entries]);

  const enterDelivery: Delivery = !running ? "start" : capabilities.steer ? "steer" : "queue";
  usePredictionDismissals();
  const predicted =
    text || chips.length || dictation || taking || conversing || offline || archived
      ? undefined
      : predictionOf(session);

  useLayoutEffect(() => {
    const element = field.current;
    if (!caretAtEnd.current || !element) return;
    caretAtEnd.current = false;
    element.setSelectionRange(element.value.length, element.value.length);
  }, [text]);

  const type = (next: string) => {
    draft.update({ text: next, failure: null });
  };

  const deliver = (
    text: string,
    delivery: Delivery,
    files: readonly Attachment[],
    spans?: readonly Span[],
    quote?: string,
    message?: Outgoing,
  ) => {
    const outgoing = quotedReply(quote, text);
    onSent();
    const sentAt = Date.now();
    const sent = files.length
      ? source.send(
          id,
          outgoing,
          delivery,
          files.map((file) => file.id),
        )
      : source.send(id, outgoing, delivery);
    void sent.then((outcome) => {
      if (!spans) draft.update({ taking: null });
      const outgoing = draft.read().outgoing.filter((other) => other !== message);
      if (outcome.ok) {
        draft.update({ outgoing });
        if (spans?.length) {
          const project = source.forMachine ? splitId(session.project)!.id : session.project;
          learn(
            voice,
            { machine, session: id, project },
            corrections(text, spans),
            () => isCurrentDraft(machine, id, draft),
            sentAt,
          );
        }
        return;
      }
      const current = draft.read();
      const recording = activeRecording(draft);
      const back = current.quote ? quotedReply(quote, text) : text;
      const inBack = back.length - text.length;
      const shift = back ? back.length + 1 : 0;
      draft.update({
        ...(recording?.send && { dictation: { ...recording, send: undefined } }),
        outgoing,
        quote: current.quote ?? quote,
        insertion: back && current.text ? recording?.prepend(back, spans ?? []) : undefined,
        text: [back, current.text].filter(Boolean).join("\n"),
        spans: [
          ...(spans ?? []).map((span) => ({
            ...span,
            start: span.start + inBack,
            end: span.end + inBack,
          })),
          ...current.spans.map((span) => ({
            ...span,
            start: span.start + shift,
            end: span.end + shift,
          })),
        ].slice(-spanLimit),
        chips: [...uploaded(files, outcome.failure), ...current.chips],
        failure: outcome.failure.message,
      });
    });
  };

  const send = (delivery: Delivery) => {
    const { text, chips, spans, quote } = draft.read();
    const current = messageText(text);
    if (!canSend() || (!current && !usableChips(chips).length) || blockedBy(chips, capabilities))
      return;
    const files = readyFiles(chips);
    if (quote && Array.from(quotedReply(quote, current)).length > maxMessageLength) {
      draft.update({
        failure: "The quote and reply are too long. Shorten the reply or remove the quote.",
      });
      return;
    }
    const outgoing: Outgoing = {
      text: current,
      quote,
      chips: chips.filter((chip) => chip.state === "ready"),
    };
    draft.update({
      text: "",
      quote: undefined,
      chips: [],
      failure: null,
      outgoing: [...draft.read().outgoing, outgoing],
    });
    field.current?.focus();
    const trim = text.indexOf(current);
    deliver(
      current,
      delivery,
      files,
      spans
        .map((span) => ({
          ...span,
          start: Math.max(0, span.start - trim),
          end: Math.min(current.length, span.end - trim),
        }))
        .filter((span) => span.start < span.end),
      quote,
      outgoing,
    );
  };

  const submit = (delivery: Delivery) =>
    !offline &&
    !blocked &&
    draft.read().dictation?.kind !== "recording" &&
    finishBeforeSend(draft, session.agent, () => send(delivery));

  const stop = () => {
    const opened = openedSession();
    if (
      opened?.source === source &&
      opened.session.id === id &&
      source.getConnection() === connection
    )
      runCommand(commandById("session.stop"));
    field.current?.focus();
  };

  const take = (entry: QueueEntry, action: "remove" | "edit" | "send") => {
    if (inFlight.current.has(entry.id) || (action === "send" && !canSend())) return;
    if (action !== "remove") {
      if (draft.occupied) return;
      draft.update({ taking: action });
    }
    inFlight.current.add(entry.id);
    unqueuing.current.add(entry.id);
    showPending();
    draft.update({ failure: null });
    void source.unqueue(id, entry.id).then((outcome) => {
      unqueuing.current.delete(entry.id);
      const stillListed = listed.current.some((candidate) => candidate.id === entry.id);
      if (!outcome.ok || !stillListed) {
        inFlight.current.delete(entry.id);
        showPending();
      }
      const here = machineOf(source.getConnection()) === machine;
      if (!outcome.ok) {
        draft.update({
          ...(action !== "remove" && { taking: null }),
          failure: outcome.failure.message,
        });
      } else if (action === "send" && here && canSend()) {
        const message = { text: entry.text, chips: uploaded(entry.attachments) };
        draft.update({ outgoing: [...draft.read().outgoing, message] });
        deliver(entry.text, "start", entry.attachments ?? [], undefined, undefined, message);
      } else if (action !== "remove") {
        caretAtEnd.current = true;
        const text = [entry.text, draft.read().text].filter(Boolean).join("\n");
        draft.update({
          text,
          chips: [...uploaded(entry.attachments), ...draft.read().chips],
          taking: null,
        });
      }
      if (!here) return;
      field.current?.focus();
    });
  };

  const edit = (entry: QueueEntry) => take(entry, "edit");

  const editNewest = () => {
    if (draft.occupied) return false;
    const newest = entries.findLast((entry) => entry.kind === "follow-up");
    if (!newest) return false;
    edit(newest);
    return true;
  };

  const waiting =
    (session.state === "stopped" || session.state === "error") &&
    entries.some((entry) => entry.kind === "follow-up");

  return (
    <div className="flex flex-col gap-2">
      {session.limitWait && <LimitStop {...session.limitWait} />}
      <StopDialog key={JSON.stringify(["stop", machine, id])} session={id} machine={machine} />
      <QueueList
        entries={entries}
        failure={queueFailure}
        waiting={waiting}
        occupied={draft.occupied}
        turnRuns={running}
        sendBlocked={blocked}
        pending={pending}
        onEdit={edit}
        onSendNow={(entry) => take(entry, "send")}
        onRemove={(entry) => take(entry, "remove")}
      />
      {offline && (
        <p role="status" className="text-muted">
          {fallback.name} is not connected
        </p>
      )}
      <DictationBar bar={dictation} dismiss={() => draft.update({ dictation: undefined })} />
      {conversing && (
        <ConversationPanel
          session={session}
          capabilities={capabilities}
          onSent={onSent}
          onClosed={() => field.current?.focus()}
        />
      )}
      {deafChip && (
        <DeafNotice
          model={hearing.model}
          busy={micBusy(dictation)}
          turn={() =>
            field.current &&
            void turnIntoText(draft, deafChip, source, voice, speech(), id, field.current)
          }
        />
      )}
      <Suggestion key={JSON.stringify([machine, id])} session={id} machine={machine} />
      <MessageField
        compact
        key={machine}
        draft={draft}
        target={{ session: id }}
        agent={session.agent}
        capabilities={capabilities}
        focusKey={id}
        fieldRef={field}
        value={text}
        onChange={type}
        onSend={(queue) => submit(queue ? "queue" : enterDelivery)}
        onAltArrowUp={editNewest}
        placeholder="Send a message"
        prediction={
          predicted === undefined
            ? undefined
            : {
                text: predicted,
                accept: () => {
                  caretAtEnd.current = true;
                  type(predicted);
                },
                dismiss: () => dismissPrediction(session),
              }
        }
        readOnly={taking === "send" || !!active}
        offline={offline ? fallback.name + " is not connected" : undefined}
        action={
          <>
            <IconButton
              label={recordsAsIs ? "Record" : "Dictate"}
              shortcut={dictationShortcut}
              icon={<Mic />}
              pressed={dictation?.kind === "listening" || dictation?.kind === "recording"}
              disabled={
                offline ||
                archived ||
                conversing ||
                !!taking ||
                dictation?.kind === "transcribing" ||
                dictation?.kind === "downloading"
              }
              onPressedChange={toggleDictation}
            />
            {message || chips.length || active ? (
              <SendButton
                reason={reason}
                label={sendLabels[enterDelivery]}
                finishing={sending}
                onClick={() => submit(enterDelivery)}
              />
            ) : offline || archived || conversing || taking ? null : (
              <ConversationButton session={session} />
            )}
            {running || children.length ? (
              <IconButton
                label={children.length ? "Stop the agent and running subagents" : "Stop"}
                icon={<Square />}
                onClick={stop}
              />
            ) : null}
          </>
        }
      />
    </div>
  );
}
