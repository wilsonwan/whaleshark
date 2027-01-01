import { useFollowUpDelivery } from "../delivery";
import { useSendKey } from "./return-key";
import { Button } from "../ui/Button";
import { AgentPicker, SwitchAgentButton } from "../agent-line";
import { quoteLinks, withNotes, joinExcerpts, hasComment } from "./excerpts";
import { useBoxSend } from "./comment";
import { HeldMessages, heldRows, nameOfHeld } from "./HeldMessages";
import { tooLong } from "./length";
import { answerFromBox, type BoxAnswer } from "./box-answer";
import { fullText, arrivedAs, useUnsent } from "./unsent";
import type { UnsentMessage } from "./unsent-store";
import { Menu, MenuItem } from "../ui/Menu";
import { ArrowRight, ArrowUp, ChevronDown, Clock, MessageSquare, Square } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { FolderDialog as FolderList } from "../projects";
import type { TimelineHandle } from "../timeline";
import { commandById, openAfterSend, registerSendNext } from "../commands";
import {
  type DictationControl,
  registerDictation,
  toggleControl,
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
import { agentRunning, listedSession } from "../sessions/current";
import {
  isInPausedProject,
  appFailures,
  failed,
  mayHaveArrived,
  folderBlocked,
  useFolderRecovery,
  moving,
  ready,
  newKey,
  useConnection,
  useSource,
  useFromSource,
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
  backAgain,
  draftFor,
  keepWords,
  sentBefore,
  isCurrentDraft,
  machineOf,
  readyFiles,
  uploaded,
  usableChips,
  useDraft,
} from "./drafts";
import { blockedBy } from "./attachments";
import { isBusyReason } from "./busy";
import { canRestoreWorktree, worktreeBlock } from "./worktree-block";
import { DictationControls } from "./DictationControls";
import { useEarlierMessages } from "./earlier-messages";
import { EditingSent } from "./EditingSent";
import { EndButton, sendHints, sendWaits, type EndAction, type SendLabel } from "./EndButton";
import { MessageField } from "./MessageField";
import type { ThreadsToName } from "./thread-offers";
import { useQueue } from "./queue";
import { StopDialog, stopSession } from "./StopDialog";
import {
  ConversationPanel,
  conversationSession,
  useConversationSession,
  useStartConversation,
} from "../conversation";
import { Revealed } from "../ui/Revealed";
import { SubagentWait } from "../subagents";
import { WaitingMessages } from "./WaitingMessages";
import { readSavedSetting, useSavedSetting } from "../saved-settings/store";

/** The text as sent: spaces and line breaks trimmed from both ends. */
export const messageText = (text: string) => text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");

const sendLabels: Record<Delivery, SendLabel> = {
  start: "Send",
  steer: "Send now",
  queue: "Send when done",
};

function canContinue(session: Session) {
  return (
    session.state === "stopped" &&
    !session.hold &&
    session.archivedAt === null &&
    !moving(session) &&
    (!session.worktree || session.worktree.state === "ready")
  );
}

/**
  Alt+Enter takes the other delivery when
  both are possible. What the user typed and has not sent is kept per
  session. `children` are the rows on top of the box, above its own.
*/
export function Composer({
  session,
  onSent,
  name,
  placeholder,
  threads,
  usageRing,
  timeline,
  stoppedEnd,
  FolderDialog,
  chooseFolderAgents,
  answer,
  addsAlso,
  children,
}: {
  session: Session;
  onSent: () => void;
  /** What tells its box from another one on the page. */
  name?: string;
  /** Asks for a message to the agent when missing. */
  placeholder?: string;
  /** The threads that a message can name, in the chat of a project. */
  threads?: ThreadsToName | undefined;
  usageRing?: ReactNode;
  /** The conversation above the box, for the messages sent before and the folder it is about. */
  timeline?: RefObject<TimelineHandle | null>;
  stoppedEnd?: string | undefined;
  /** Shows the folders of the computer, to name one in the message. */
  FolderDialog: typeof FolderList;
  chooseFolderAgents: (() => void) | undefined;
  /** Answers a question with what is sent from the box, instead of sending a message. */
  answer?: BoxAnswer | undefined;
  /** More entries of the plus menu, after those for files. */
  addsAlso?: ReactNode;
  children?: ReactNode;
}) {
  const source = useSource();
  const sendKey = useSendKey();
  const { draft, machine, text, command, excerpts, chips, taking, dictation, replaces } = useDraft(
    session.id,
    session.project,
  );
  const answers = answer && !replaces && !command && answer.takes(chips) ? answer : null;
  const { unsent, messages: held } = useUnsent(session.id, machine);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const caretAtEnd = useRef(false);
  const id = session.id;
  const voice = useDictationSource();
  const speech = useSessionSpeechTarget();
  const connection = useConnection();
  const fallback = useNoticeMachine(connection.source === "server" ? connection.state : undefined);
  const offline = connection.source === "server" && !connection.live;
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
  const dictationControl = useMemo<DictationControl>(
    () => ({
      rank: "page",
      session: id,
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
    }),
    [draft, voice, speech, source, id],
  );
  useLayoutEffect(() => {
    if (archived || offline) return;
    return registerDictation(dictationControl);
  }, [dictationControl, archived, offline]);
  useBox(draft, field);
  useEscapeToCancel(draft);
  const running = agentRunning(session);
  const conversing = useConversationSession() === id;
  const earlier = useEarlierMessages({ session: id, draft, field, timeline, blocked: conversing });
  const project = useFromSource((state) =>
    state?.projects.find((row) => row.id === session.project),
  );
  const hasFolder = !project?.withoutFolder;
  const agentReason = chooseFolderAgents
    ? session.agentName + " is turned off for this folder. Choose another agent or enable it here."
    : undefined;
  const startConversation = useStartConversation(id);
  const hasRunningBelow = useFromSource(
    (state) => runningBelow(families(state?.sessions), id).length > 0,
  );
  const message = messageText(text);
  const commented = hasComment(excerpts);
  const { recovery, state: recovering } = useFolderRecovery(session);
  const blocked =
    (!replaces && canRestoreWorktree(session, connection) ? undefined : worktreeBlock(session)) ??
    (folderBlocked(recovering)
      ? recovering?.phase === "sending"
        ? "Resuming the message…"
        : "Check the session’s folder before sending."
      : undefined);
  const resume =
    recovering?.phase === "ready" &&
    !running &&
    !archived &&
    !session.worktree &&
    (recovering.attempt.kind === "turn"
      ? !!recovering.attempt.retry
      : recovering.attempt.original());
  const retryTurn = resume && recovering.attempt.kind === "turn";
  const canSend = (ordinary = false, answering = false) => {
    const current = source.getState()?.sessions.find((item) => item.id === id);
    return (
      (answering || !agentReason) &&
      !folderBlocked(recovery.read()) &&
      current?.agent === session.agent &&
      isCurrentDraft(machine, id, draft) &&
      machineOf(source.getConnection()) === machine &&
      (!current.worktree ||
        current.worktree.state === "ready" ||
        (ordinary && canRestoreWorktree(current, source.getConnection())))
    );
  };
  const secretWarning = draft.secrets.textProblem(
    text,
    draft.secrets.values.length
      ? fullText({ text: message, command, excerpts, files: readyFiles(chips) })
      : message,
  );
  const secretProblem =
    secretWarning ??
    draft.secrets.problem(
      connection,
      running || archived || resume || !!replaces || !!answers || !!sentBefore(chips)?.length,
    );
  const reason =
    secretProblem ??
    blocked ??
    (!answers ? agentReason : undefined) ??
    (resume && offline ? "Reconnect before resuming." : undefined) ??
    (!retryTurn ? blockedBy(sending ? [] : chips, capabilities, source) : undefined) ??
    (answers?.isBusy && !taking ? "An answer is on its way" : undefined) ??
    (!retryTurn && !speaking && !message && !commented && !usableChips(chips).length
      ? "Write a message"
      : undefined);
  const deafChip = hearing.hears ? undefined : chips.find((chip) => chip.file.kind === "audio");
  const queue = useQueue(session);
  const { entries } = queue;
  useLayoutEffect(() => {
    if (held.length) unsent.retire((message) => entries.some((entry) => arrivedAs(message, entry)));
  }, [unsent, held, entries]);
  useLayoutEffect(() => {
    return unsent.observe((current) => {
      const seq = source.timelinePosition(id);
      if (seq === undefined) return undefined;
      const displayOnly =
        current.queue.count !== entries.length ||
        (entries.length > 0 && (queue.failure !== null || current.queue.version !== queue.version));
      return { seq, queue: entries.map(({ id }) => id), ...(displayOnly && { displayOnly }) };
    });
  }, [unsent, source, id, entries, queue.failure, queue.version]);
  const editNewest = useRef<(() => boolean) | null>(null);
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

  const followUp = useFollowUpDelivery(connection, capabilities.steer);
  const canChoose = running && !replaces && capabilities.steer;
  const enterDelivery: Delivery = !running || replaces ? "start" : followUp;
  const alternate: Delivery = replaces
    ? "start"
    : canChoose && followUp === "queue"
      ? "steer"
      : "queue";
  usePredictionDismissals();
  const predicted =
    text || chips.length || replaces || dictation || taking || conversing || offline || archived
      ? undefined
      : predictionOf(session);

  useLayoutEffect(() => {
    const element = field.current;
    if (!caretAtEnd.current || !element) return;
    caretAtEnd.current = false;
    element.setSelectionRange(element.value.length, element.value.length);
  }, [text]);

  const type = (next: string, files = draft.read().chips, start?: number, command?: string) => {
    draft.update({ text: next, chips: files, failure: null, ...(command && { command }) }, start);
  };

  const deliver = (
    {
      text,
      command,
      delivery,
      excerpts,
      files,
      replaces,
      again,
    }: Pick<
      UnsentMessage,
      "command" | "text" | "delivery" | "excerpts" | "files" | "replaces" | "again"
    >,
    originalSpans?: readonly Span[],
    next = false,
    spoken?: (failure: string | null) => void,
  ) => {
    if (draft.secrets.busy) return;
    const warning = draft.secrets.textProblem(text, text);
    if (warning) {
      spoken?.(warning);
      return;
    }
    if (draft.secrets.values.length) {
      if (secretProblem || delivery !== "start" || again?.length || replaces || spoken) return;
      const body = fullText({ text, command, excerpts, files });
      const secrets = draft.secrets;
      const key = secrets.retry?.text === body ? secrets.retry.key : newKey();
      secrets.retry = { key, text: body };
      secrets.sending = true;
      draft.update({ taking: "send", failure: null });
      const links = quoteLinks(excerpts, command);
      void source
        .send(
          id,
          body,
          "start",
          files.length ? files.map((f) => f.id) : undefined,
          undefined,
          key,
          undefined,
          links.length ? links : undefined,
          undefined,
          secrets.values,
        )
        .catch(() => ({ ok: false }))
        .then((result) => {
          secrets.sending = false;
          if (!result.ok) {
            draft.update({
              taking: null,
              failure: "Could not send the protected message. Check the session and retry.",
            });
            return;
          }
          secrets.retry = undefined;
          draft.update({ taking: null, text: "", chips: [], excerpts: [], failure: null });
          onSent();
          if (next) openAfterSend(session);
        });
      return;
    }
    const at = Date.now();
    const recordings = draft.read().chips.filter((chip) => chip.clip);
    const saved = unsent.add(
      {
        key: newKey(),
        at,
        text,
        command,
        delivery,
        excerpts,
        files,
        state: "waiting",
        project: session.project,
        agent: session.agent,
        ...(archived && { archived }),
        ...(replaces && { replaces, replaceThrough: source.timelinePosition(id, "visible") ?? 0 }),
        ...(again?.length && { again }),
      },
      (outcome, { text, files, originalKey, command: sentCommand }) => {
        if (!outcome) return spoken?.("Message removed.");
        spoken?.(outcome.ok ? null : outcome.failure.message);
        const spans = originalKey ? undefined : originalSpans;
        const draft = draftFor(id, machine);
        if (outcome.ok) {
          if (!spans?.length) return;
          const project = source.forMachine ? splitId(session.project)!.id : session.project;
          learn(
            voice,
            { machine, session: id, project },
            corrections(text, spans),
            () => isCurrentDraft(machine, id, draft),
            at,
          );
          return;
        }
        const current = draft.read();
        const recording = activeRecording(draft);
        const shift = text ? text.length + 1 : 0;
        draft.update({
          ...(recording?.send && { dictation: { ...recording, send: undefined } }),
          command: text ? sentCommand : current.command,
          excerpts: joinExcerpts(excerpts, current.excerpts),
          insertion: text && current.text ? recording?.prepend(text, spans ?? []) : undefined,
          text: [text, current.text].filter(Boolean).join("\n"),
          spans: [
            ...(spans ?? []),
            ...current.spans.map((span) => ({
              ...span,
              start: span.start + shift,
              end: span.end + shift,
            })),
          ].slice(-spanLimit),
          chips: [
            ...backAgain(uploaded(files, outcome.failure, recordings), again),
            ...current.chips,
          ],
          ...(replaces && !current.replaces && { replaces }),
          failure: outcome.failure.message,
        });
      },
      next && !offline
        ? () => {
            if (field.current) openAfterSend(session);
          }
        : undefined,
      !originalSpans && !spoken,
    );
    if (!saved) {
      const failure = "The message could not be saved for sending. Free some space and try again.";
      if (spoken) {
        spoken(keepSpoken(text, failure));
        return;
      }
      draft.update({
        ...(!originalSpans && { text, chips: backAgain(uploaded(files), again), taking: null }),
        failure,
      });
      return;
    }
    recovery.sentDraft();
    if (originalSpans) {
      draft.update({
        text: "",
        excerpts: [],
        chips: [],
        ...(!isBusyReason(draft.read().failure) && { failure: null }),
        replaces: undefined,
        restored: undefined,
      });
      field.current?.focus();
    }
    onSent();
    void unsent.send(source);
  };

  const keepSpoken = (text: string, failure: string) => {
    keepWords(draft, text, { failure });
    return failure;
  };

  const sendSpoken = async (text: string) => {
    if (draft.secrets.busy || draft.secrets.values.length)
      return "Finish reviewing and sending the secrets first.";
    const state = recovery.read();
    if (folderBlocked(state)) return keepSpoken(text, "Check the session’s folder before sending.");
    if (state?.phase === "ready" && state.attempt.kind === "turn" && state.attempt.retry)
      return keepSpoken(text, "Resume the earlier message before sending.");
    const current = draft.read().text;
    if (messageText(current)) return keepSpoken(text, "Check the message box before sending.");
    if (current) draft.update({ text: "" });
    const now = source.getState()?.sessions.find((item) => item.id === id);
    if (!now) return keepSpoken(text, "The session is gone.");
    if (
      now.worktree &&
      now.worktree.state !== "ready" &&
      !canRestoreWorktree(now, source.getConnection())
    )
      return keepSpoken(text, worktreeBlock(now) ?? "The worktree is not ready yet.");
    const delivery = agentRunning(now) ? followUp : "start";
    return new Promise<string | null>((resolve) => {
      deliver({ text, delivery, excerpts: [], files: [] }, undefined, false, resolve);
    });
  };

  const send = (delivery: Delivery, next: boolean) => {
    const { text, command, chips, spans, excerpts, replaces } = draft.read();
    const current = messageText(text);
    const isEmpty = !current && !hasComment(excerpts) && !usableChips(chips).length;
    if (
      !canSend(delivery === "start" && !replaces) ||
      isEmpty ||
      blockedBy(chips, capabilities, source)
    )
      return;
    const files = readyFiles(chips);
    const failure = tooLong(current, withNotes(excerpts, files), command);
    if (failure) {
      draft.update({ failure });
      return;
    }
    const trim = text.indexOf(current);
    deliver(
      { text: current, command, delivery, excerpts, files, replaces, again: sentBefore(chips) },
      spans
        .map((span) => ({
          ...span,
          start: Math.max(0, span.start - trim),
          end: Math.min(current.length, span.end - trim),
        }))
        .filter((span) => span.start < span.end),
      next,
    );
  };

  const sendAnswer = (to: BoxAnswer, next: boolean) => {
    const { text, chips, excerpts } = draft.read();
    const current = messageText(text);
    const isEmpty = !current && !hasComment(excerpts) && !usableChips(chips).length;
    if (!canSend(false, true) || isEmpty || blockedBy(chips, capabilities, source)) return;
    if (!to.takes(chips)) {
      draft.update({ failure: "This recording cannot go with an answer." });
      return;
    }
    void answerFromBox(draft, current, to).then((wasTaken) => {
      if (!wasTaken || !field.current) return;
      onSent();
      if (next) openAfterSend(session);
    });
  };

  const submit = (delivery: Delivery, next = false, to = answers) => {
    const current = draft.read();
    if (
      draft.secrets.busy ||
      secretProblem ||
      current.taking ||
      to?.isBusy ||
      blocked ||
      folderBlocked(recovery.read())
    )
      return;
    if (resume) {
      if (offline || recovery.read() !== recovering) return;
      if (retryTurn) {
        if (!canSend()) return;
        void recovery.resume().then((problem) => {
          if (problem === null && field.current) onSent();
        });
        return;
      }
      if (recovering.attempt.kind !== "draft" || !recovering.attempt.original()) return;
      to = null;
    }
    if (blockedBy(current.chips, capabilities, source)) return;
    if (isBusyReason(current.failure)) draft.update({ failure: null });
    if (current.dictation && !micBusy(current.dictation) && (current.text || current.chips.length))
      draft.update({ dictation: undefined });
    finishBeforeSend(draft, session.agent, () => {
      if (isInPausedProject(source, id)) return;
      if (to) sendAnswer(to, next);
      else send(delivery, next);
    });
  };

  const stop = () => {
    if (listedSession(id)?.source === source && source.getConnection() === connection)
      stopSession(source, id);
    field.current?.focus();
  };

  const take = (entry: QueueEntry, action: "edit" | "send") => {
    if (inFlight.current.has(entry.id) || (action === "send" && !canSend())) return;
    if (draft.occupied) return;
    draft.update({ taking: action });
    inFlight.current.add(entry.id);
    unqueuing.current.add(entry.id);
    showPending();
    draft.update({ failure: null });
    void source.unqueue(id, entry.id, entry.revision ?? 0).then((outcome) => {
      unqueuing.current.delete(entry.id);
      const stillListed = listed.current.some((candidate) => candidate.id === entry.id);
      if (!outcome.ok || !stillListed) {
        inFlight.current.delete(entry.id);
        showPending();
      }
      const here = machineOf(source.getConnection()) === machine;
      if (!outcome.ok && !mayHaveArrived(outcome.failure)) {
        draft.update({
          taking: null,
          failure: outcome.failure.message,
        });
      } else if (outcome.ok && action === "send" && here && canSend()) {
        const files = entry.attachments ?? [];
        deliver({ text: entry.text, delivery: "start", excerpts: [], files, again: entry.reused });
      } else {
        caretAtEnd.current = true;
        const text = [entry.text, draft.read().text].filter(Boolean).join("\n");
        draft.update({
          text,
          chips: [...backAgain(uploaded(entry.attachments), entry.reused), ...draft.read().chips],
          ...(!outcome.ok && {
            failure: `${outcome.failure.message}.`,
            uncertainRemoval: true,
          }),
          taking: null,
        });
      }
      if (!here) return;
      field.current?.focus();
    });
  };

  const sendable = !!message || commented || chips.length > 0 || speaking;
  const [queueBusy, setQueueBusy] = useState(false);
  const [heldBusy, setHeldBusy] = useState(false);
  const isAnswering = taking === "send" && sendable;
  const stoppable = ready(connection) && (running || hasRunningBelow);
  const stopLabel = hasRunningBelow ? "Stop the agent and running subagents" : "Stop";
  const stoppedResume = draft.read().resume;
  const mayResume =
    stoppedEnd !== undefined &&
    canContinue(session) &&
    !blocked &&
    !resume &&
    !project?.archived &&
    ready(connection) &&
    !stoppable &&
    !draft.occupied &&
    !replaces &&
    !dictation &&
    !conversing &&
    !queueBusy &&
    !heldBusy &&
    (stoppedResume?.end !== stoppedEnd || stoppedResume.pending);
  const carryOn = async () => {
    const latest = draft.read();
    if (
      !mayResume ||
      draft.occupied ||
      latest.replaces ||
      latest.dictation ||
      latest.resume?.pending ||
      latest.resume?.end === stoppedEnd ||
      recovery.read() !== recovering ||
      !canSend()
    )
      return;
    const state = source.getState();
    const current = state?.sessions.find((item) => item.id === id);
    if (
      !current ||
      !canContinue(current) ||
      state?.projects.find((row) => row.id === current.project)?.archived ||
      !ready(source.getConnection())
    )
      return;
    const sent = timeline?.current?.resume(stoppedEnd);
    if (!sent) return;
    const attempt = { end: stoppedEnd, pending: true };
    draft.update({ resume: attempt, failure: null });
    field.current?.focus();
    const result = await sent.catch(() => failed(appFailures.connection_lost));
    if (draft.read().resume !== attempt) return;
    if (!result.ok) {
      draft.update({ resume: undefined, failure: result.failure.message });
      return;
    }
    draft.update({ resume: { end: stoppedEnd, pending: false } });
    if (field.current) onSent();
  };
  const talks =
    !!startConversation &&
    !(
      sendable ||
      recovering?.phase === "ready" ||
      excerpts.length ||
      unsent.waiting ||
      offline ||
      blocked ||
      archived ||
      conversing ||
      taking
    );
  const end: EndAction =
    stoppable && !sendable && !resume
      ? { kind: "stop", label: stopLabel }
      : mayResume
        ? { kind: "resume", pending: !!stoppedResume?.pending }
        : talks
          ? { kind: "voice" }
          : {
              kind: "send",
              label: resume ? "Resume" : answers ? "Answer" : sendLabels[enterDelivery],
              ...(retryTurn && {
                hint: "Send the message that could not start. Your draft stays here.",
              }),
              ...(answers
                ? { alternate: sendLabels[enterDelivery] }
                : canChoose && { alternate: sendLabels[alternate] }),
              ...(reason && { reason }),
              ...(speaking && { hint: sendHints[active ? "words" : "recording"] }),
              ...(sending && { working: sendWaits[active ? "words" : "recording"] }),
              ...(isAnswering && { working: sendWaits.answer }),
            };
  const sendNext = commandById("session.sendNext");
  const showMenu = !resume && end.kind === "send" && !reason && !sending && !taking;
  useLayoutEffect(() => {
    if (showMenu && field.current)
      return registerSendNext(field.current, () => submit(enterDelivery, true));
  });
  const press = (kind: EndAction["kind"]) => {
    if (kind === "stop") return stop();
    if (kind === "resume") return void carryOn();
    if (kind === "send") {
      field.current?.focus();
      return submit(enterDelivery, false, null);
    }
    if (dictation && !micBusy(dictation)) draft.update({ dictation: undefined });
    startConversation?.();
  };
  useBoxSend(draft, () => {
    field.current?.focus();
    submit(enterDelivery);
  });
  const [expanded, setExpanded] = useState<string>();
  const request = session.state === "needs-you" ? session.request.id : undefined;
  const local = heldRows(held, entries);
  const visible = queue.visible;
  const total = visible.length + local.length;
  const folds =
    request !== undefined &&
    total > 0 &&
    local.every((row) => row.state === "waiting") &&
    !queueBusy &&
    !heldBusy;
  const open = expanded === request;
  const first = visible[0] ?? local[0];
  const waits =
    visible.length && local.length
      ? "agent and connection"
      : visible.length
        ? "agent"
        : "connection";

  return (
    <div className="flex flex-col">
      {children}
      {agentReason && !offline && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-small text-muted">
          {agentReason}
          <SwitchAgentButton session={session} />
          <Button size="small" onClick={chooseFolderAgents}>
            Choose folder agents
          </Button>
        </div>
      )}
      {recovering?.phase === "ready" && recovering.problem && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {recovering.problem}
        </p>
      )}
      <StopDialog key={JSON.stringify(["stop", machine, id])} session={id} machine={machine} />
      {folds && first && (
        <button
          type="button"
          className="box-row flex min-h-7 min-w-0 items-center gap-1.5 text-left text-small text-muted hover:text-primary"
          aria-expanded={open}
          onClick={() => setExpanded(open ? undefined : request)}
        >
          <ChevronDown
            aria-hidden
            className={open ? "size-3.5 shrink-0 rotate-180" : "size-3.5 shrink-0"}
          />
          <span className="shrink-0">
            {total} waiting for the {waits} ·
          </span>
          <span className="min-w-0 truncate">
            <Revealed text={first.text || nameOfHeld(local[0]) || "Attachment"} />
          </span>
        </button>
      )}
      <WaitingMessages
        folded={folds && !open}
        onBusy={setQueueBusy}
        key={JSON.stringify(["waiting", machine, id])}
        session={session}
        queue={queue}
        draft={draft}
        capabilities={capabilities}
        sendBlocked={worktreeBlock(session) ?? blocked}
        taking={{ pending, take }}
        editNewest={editNewest}
        onSent={onSent}
        onDone={() => field.current?.focus()}
      />
      <HeldMessages
        folded={folds && !open}
        onBusy={setHeldBusy}
        key={JSON.stringify(["held", machine, id])}
        unsent={unsent}
        sendBlocked={worktreeBlock(session) ?? blocked}
        messages={held}
        capabilities={capabilities}
        entries={entries}
        draft={draft}
        onChange={() => void unsent.send(source)}
        onDone={() => field.current?.focus()}
      />
      <DictationBar draft={draft} bar={dictation} />
      {conversing && (
        <ConversationPanel
          session={session}
          send={sendSpoken}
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
      {replaces && <EditingSent draft={draft} onStopped={() => field.current?.focus()} />}
      {!!session.piStatus?.length && session.request?.kind !== "question" && (
        <div
          role="status"
          aria-label="Pi status"
          className="flex max-h-36 items-start gap-2 overflow-y-auto px-2 text-small leading-6 text-muted"
        >
          <span className="text-meta font-medium leading-6">Pi</span>
          <ul className="min-w-0 wrap-anywhere">
            {session.piStatus.map((line, index) => (
              <li key={index}>
                <Revealed text={line} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {!answer && !archived && (session.state === "working" || session.state === "done") && (
        <SubagentWait key={session.id} session={session} />
      )}
      <MessageField
        secretWarning={secretWarning}
        key={machine}
        draft={draft}
        target={{ session: id }}
        agent={session.agent}
        offerName={session.agentName}
        offerModel={session.model}
        capabilities={capabilities}
        focusKey={id}
        fieldRef={field}
        value={text}
        onChange={type}
        onSend={(alt) =>
          alt && answers
            ? submit(enterDelivery, false, null)
            : submit(alt ? alternate : enterDelivery)
        }
        onAltArrowUp={() => editNewest.current?.() ?? false}
        onArrow={earlier.keyDown}
        folderPlace={{
          Dialog: FolderDialog,
          start: () => (hasFolder ? (timeline?.current?.folder ?? undefined) : undefined),
        }}
        name={name}
        threads={threads}
        addsAlso={addsAlso}
        placeholder={placeholder ?? `Message ${session.agentName}`}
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
        readOnly={taking === "send" || (dictation?.kind === "recording" && sending)}
        offline={offline ? fallback.name + " is not connected" : undefined}
        action={
          <>
            <AgentPicker session={session} />
            {usageRing}
            <DictationControls
              bar={dictation}
              records={recordsAsIs}
              disabled={offline || archived || conversing || !!taking}
              onPress={() => toggleControl(dictationControl)}
            />
            {stoppable && sendable && (
              <IconButton label={stopLabel} icon={<Square />} onClick={stop} />
            )}
            {showMenu && (
              <Menu
                align="end"
                wide
                finalFocus={() => field.current ?? false}
                trigger={<IconButton label="Send options" icon={<ChevronDown />} />}
              >
                <MenuItem icon={<ArrowUp />} hint={sendKey} onClick={() => submit(enterDelivery)}>
                  {answers ? "Answer" : sendLabels[enterDelivery]}
                </MenuItem>
                {answers && (
                  <MenuItem
                    icon={<MessageSquare />}
                    hint="Alt+Enter"
                    onClick={() => submit(enterDelivery, false, null)}
                  >
                    {sendLabels[enterDelivery]}
                  </MenuItem>
                )}
                {canChoose && (
                  <MenuItem
                    icon={<Clock />}
                    {...(!answers && { hint: "Alt+Enter" })}
                    onClick={() => submit(alternate, false, null)}
                  >
                    {sendLabels[alternate]}
                  </MenuItem>
                )}
                <MenuItem
                  icon={<ArrowRight />}
                  hint={sendNext.shortcut}
                  onClick={() => submit(enterDelivery, true)}
                >
                  {sendNext.title}
                </MenuItem>
              </Menu>
            )}
            <EndButton
              sendKey={sendKey}
              action={end}
              onPress={press}
              onResume={() => {
                if (resume) press("send");
              }}
              onAnswer={() => {
                field.current?.focus();
                if (answers) submit(enterDelivery);
              }}
            />
          </>
        }
      />
      <div aria-live="polite" className="sr-only">
        {earlier.said && <p key={earlier.said.key}>{earlier.said.text}</p>}
      </div>
    </div>
  );
}
