import { AgentPicker } from "../agent-line";
import { waitAction } from "../usage";
import { quotedReply } from "./quote";
import { waitingWord } from "./waiting-word";
import { maxMessageLength, type Attachment } from "@whaleshark/protocol";
import { Square } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { commandById, runCommand } from "../commands/registry";
import {
  registerDictation,
  toggleDictation,
  useDictationSource,
  useSessionSpeechTarget,
} from "../dictation";
import { useNoticeMachine } from "../machines/name";
import { activeRecording, dictate, finishBeforeSend, micBusy, sendsWhenReady } from "./dictate";
import { useBox } from "./ongoing";
import { useHearing } from "./hearing";
import { DeafNotice } from "./DeafNotice";
import { recordClip, stopRecording, turnIntoText, useEscapeToCancel } from "./recording";
import { DictationBar } from "./DictationBar";
import { useCapabilities } from "../new-session/agents";
import { agentRunning, openedSession } from "../sessions/current";
import {
  useConnection,
  useSource,
  useSourceState,
  type Delivery,
  type QueueEntry,
  type Session,
  splitId,
  families,
  runningBelow,
} from "../sessions";
import { IconButton } from "../ui/IconButton";
import { learn } from "./learning";
import { corrections, spanLimit, type Span } from "./spans";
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
import { DictationControls } from "./DictationControls";
import { EndButton, sendHints, sendWaits, type EndAction, type SendLabel } from "./EndButton";
import { MessageField } from "./MessageField";
import { useQueue } from "./queue";
import { StopDialog } from "./StopDialog";
import {
  ConversationPanel,
  conversationSession,
  useConversationSession,
  useStartConversation,
} from "../conversation";
import { QueueList } from "./QueueList";
import { readSavedSetting, useSavedSetting } from "../saved-settings/store";

/** The text as sent: spaces and line breaks trimmed from both ends. */
export const messageText = (text: string) => text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");

const sendLabels: Record<Delivery, SendLabel> = {
  start: "Send",
  steer: "Send now",
  queue: "Send when done",
};

/**
  Enter sends and Shift+Enter starts a new line. While the agent runs, Enter steers the turn
  when the agent can be steered and queues the message otherwise, Alt+Enter always queues, and
  the button at the right end stops the agent. What the user typed and has not sent is kept per
  session. `children` are the rows on top of the box, above its own.
*/
export function Composer({
  session,
  onSent,
  children,
}: {
  session: Session;
  onSent: () => void;
  children?: ReactNode;
}) {
  const source = useSource();
  const { draft, machine, text, quote, chips, taking, dictation, outgoing } = useDraft(
    session.id,
    session.project,
  );
  const field = useRef<HTMLTextAreaElement | null>(null);
  const caretAtEnd = useRef(false);
  const id = session.id;
  const voice = useDictationSource();
  const speech = useSessionSpeechTarget();
  const connection = useConnection();
  const fallback = useNoticeMachine(connection.source === "server" ? connection.state : undefined);
  const offline = !!source.forMachine && connection.source === "server" && !connection.live;
  const archived = session.archivedAt !== null;
  const active = activeRecording(draft);
  const sending = sendsWhenReady(dictation);
  const speaking = !!active || dictation?.kind === "recording";
  const agentCapabilities = useCapabilities(source, session.agent);
  const hearing = useHearing(source, session.agent, session.model, agentCapabilities);
  const capabilities = { ...agentCapabilities, audio: hearing.hears };
  const [sendsRecordings] = useSavedSetting("dictation.sendRecordings");
  const recordsAsIs = sendsRecordings && hearing.hears;
  const hears = useRef(hearing.hears);
  hears.current = hearing.hears;
  useLayoutEffect(() => {
    if (archived || offline) return;
    return registerDictation({
      rank: "page",
      start: () => {
        if (conversationSession() === id) return;
        field.current?.focus();
        if (readSavedSetting("dictation.sendRecordings") && hears.current)
          return recordClip(draft, voice, source, id);
        if (field.current) dictate(draft, speech(), voice, source, id, field.current);
      },
      listening: () => {
        const kind = draft.read().dictation?.kind;
        return kind === "listening" || kind === "recording";
      },
      finish: () => stopRecording(draft, "finish"),
    });
  }, [draft, voice, speech, source, id, archived, offline]);
  useBox(draft, field);
  useEscapeToCancel(draft);
  const running = agentRunning(session);
  const conversing = useConversationSession() === id;
  const startConversation = useStartConversation(id);
  const below = runningBelow(families(useSourceState()?.sessions), id);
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
  const reasonNotToWrite = offline ? fallback.name + " is not connected" : blocked;
  const reason =
    reasonNotToWrite ??
    blockedBy(sending ? [] : chips, capabilities) ??
    (!speaking && !message && !usableChips(chips).length ? "Write a message" : undefined);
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

  const submit = (delivery: Delivery) => {
    const current = draft.read();
    if (offline || blocked || blockedBy(current.chips, capabilities)) return;
    if (current.dictation && !micBusy(current.dictation) && (current.text || current.chips.length))
      draft.update({ dictation: undefined });
    finishBeforeSend(draft, session.agent, () => send(delivery));
  };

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
    const newest = entries.findLast((entry) => entry.kind === "follow-up" && !waitingWord(entry));
    if (!newest) return false;
    edit(newest);
    return true;
  };

  const waiting =
    (session.state === "stopped" || session.state === "error") &&
    entries.some((entry) => entry.kind === "follow-up");

  const sendable = !!message || chips.length > 0 || speaking;
  const stoppable = running || below.length > 0;
  const stopLabel = below.length ? "Stop the agent and running subagents" : "Stop";
  const talks =
    !!startConversation &&
    !(sendable || quote || outgoing.length || reasonNotToWrite || archived || conversing || taking);
  const end: EndAction =
    stoppable && !sendable
      ? { kind: "stop", label: stopLabel }
      : talks
        ? { kind: "voice" }
        : {
            kind: "send",
            label: sendLabels[enterDelivery],
            ...(reason && { reason }),
            ...(speaking && { hint: sendHints[active ? "words" : "recording"] }),
            ...(sending && { working: sendWaits[active ? "words" : "recording"] }),
          };
  const press = (kind: EndAction["kind"]) => {
    if (kind === "stop") return stop();
    if (kind === "send") {
      field.current?.focus();
      return submit(enterDelivery);
    }
    if (dictation && !micBusy(dictation)) draft.update({ dictation: undefined });
    startConversation?.();
  };
  const next = session.limitWait && waitAction(session.limitWait.action);

  return (
    <div className="flex flex-col">
      {children}
      {next && <p className="box-row text-muted">{next}</p>}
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
        <p role="status" className="box-row text-muted">
          {fallback.name} is not connected
        </p>
      )}
      <DictationBar draft={draft} bar={dictation} />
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
      <MessageField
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
        placeholder={`Message ${session.agentName}`}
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
        readOnly={taking === "send" || !!active || sending}
        offline={offline ? fallback.name + " is not connected" : undefined}
        action={
          <>
            <AgentPicker session={session} />
            <DictationControls
              bar={dictation}
              records={recordsAsIs}
              sendShowsWork
              disabled={offline || archived || conversing || !!taking}
              onPress={toggleDictation}
            />
            {stoppable && sendable && (
              <IconButton label={stopLabel} icon={<Square />} onClick={stop} />
            )}
            <EndButton action={end} onPress={press} />
          </>
        }
      />
    </div>
  );
}
