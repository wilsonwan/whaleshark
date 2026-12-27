import { useFollowUpDelivery } from "../delivery";
import { Mic, MicOff, Pause, Play, X } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { useDesktop } from "../connection";
import type { Desktop } from "../desktop";
import { localMachine } from "../desktop/server";
import { unavailableLines } from "../dictation/display";
import { dictationParams, finishOngoing, useUnheard } from "../dictation";
import { useSpeechTarget, type SpeechEngine, type SpeechTarget } from "../dictation/place";
import { useDictation, useDictationSource, type DictationSource } from "../dictation/source";
import { useMachines } from "../machines";
import {
  readingMachine,
  readVoiceChoice,
  useReadAloud,
  useVoice,
  type VoiceRequest,
} from "../read-aloud";
import { currentView, getHistory } from "../history";
import { agentRunning, openedSession } from "../sessions/current";
import {
  useConnection,
  useSource,
  type AgentCapabilities,
  type SessionSource,
  type Session,
  splitId,
} from "../sessions";
import { startsTurn } from "../turns";
import { worktreeBlock } from "../composer/worktree-block";
import { openFirstTalk, openSettings } from "../shell/overlays";
import { IconButton } from "../ui/IconButton";
import { SoundBars, type SoundFeed } from "../ui/SoundBars";
import { begin as beginActivity } from "../update/current";
import {
  createConversation,
  type Conversation,
  type ConversationSession,
  type ConversationState,
  type ConversationOptions,
  type Phase,
} from "./conversation";
import { dictationTranscriber, microphoneEars, playerMouth } from "./ports";
import { readConversationSettings } from "./settings";

const listeners = new Set<() => void>();
let active: string | null = null;
let endedNote: string | null = null;

export const leftNote = "The conversation ended when the session was left.";
export const changedNote = "The conversation ended because the connection changed.";

/** What a conversation on the New session page goes by, until what is said first starts a session. */
export const beforeSession = "";

/** The session that a conversation started, until it goes on there. */
let startedIn: { id: string; controls: ConversationState; pending?: Conversation } | null = null;
let newConversation: Conversation | undefined;

function setActive(session: string | null, started: typeof startedIn = null) {
  startedIn?.pending?.end();
  active = session;
  endedNote = null;
  startedIn = started;
  for (const listener of listeners) listener();
}

function keepEnded(note: string) {
  endedNote = note;
  for (const listener of listeners) listener();
}

/** Goes on with the conversation of the New session page, if one is on, in the session it started. */
export function continueIn(session: string) {
  if (active !== beforeSession || endedNote !== null || !newConversation) return;
  setActive(session, { id: session, controls: newConversation.state() });
}

const readEndedNote = () => endedNote;

/** Forgets the conversation and its ending, as a page load does. */
export function forgetConversation() {
  setActive(null);
}

function subscribeActive(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const endedState: ConversationState = {
  phase: "listening",
  muted: false,
  paused: false,
  ended: true,
  note: null,
};

const unfocused = () => {
  const focused = document.activeElement;
  return !focused || focused === document.body || focused.matches("[data-end-button]");
};

/** The session with a voice conversation on now, if any, for code outside React. */
export const conversationSession = () => active;

/** The session with a voice conversation on, if any. One runs at a time. */
export function useConversationSession(): string | null {
  return useSyncExternalStore(
    subscribeActive,
    () => active,
    () => active,
  );
}

export const phaseLabels: Record<Phase, string> = {
  listening: "Listening",
  writing: "Writing",
  working: "Working",
  speaking: "Speaking",
};

type Ready =
  | { ok: true; source: DictationSource; machine: string; engine?: SpeechEngine }
  | {
      ok: false;
      message: string;
      /** Where it only lacks a speech model. */
      withoutModel?: Extract<SpeechTarget, { ok: true }>;
    };

/** Whether dictation can turn speech into text where it is set to run. */
export function dictationReady(target: SpeechTarget): Ready {
  if (!target.ok) return { ok: false, message: target.message };
  const status = target.source.state();
  if (status.status === "unavailable")
    return { ok: false, message: unavailableLines[status.reason] };
  const provider = target.engine ?? status.state.cloud?.provider ?? "local";
  if (provider === "local") {
    const chosen = status.state.models.find((model) => model.id === status.state.model);
    if (chosen?.download.state !== "ready")
      return {
        ok: false,
        message: "Download a dictation model first.",
        withoutModel: target,
      };
  }
  return {
    ok: true,
    source: target.source,
    machine: target.name,
    ...(target.engine && { engine: target.engine }),
  };
}

const inView = (session: string) =>
  session === beforeSession
    ? currentView(getHistory()).kind === "new"
    : openedSession()?.session.id === session;

/**
  Starts a voice conversation in the session, or on the New session page for `beforeSession`, or leads to what is missing. Null when this app has no
  voice, or the server is too old for it.
*/
export function useStartConversation(session: string): (() => void) | null {
  const source = useSource();
  const speech = useSpeechTarget(source.machineId ?? localMachine);
  const tools = useReadAloud();
  const machine = source.machineId ?? localMachine;
  const voice = useVoice(machine);
  const { machines } = useMachines();
  const own = useDictation();
  const background = useDesktop().linux?.background;
  const tooOld = own.status === "unavailable" && own.reason === "no-dictation" && !speech().ok;
  if (!tools || tooOld) return null;
  const missingVoice = () => {
    const choice = readVoiceChoice();
    if (choice.kind !== "model") return undefined;
    const reader = tools.sourceFor(readingMachine(choice.modelComputer, machines, machine));
    const status = reader?.status();
    return status?.status === "available" && status.state.model.download.state !== "ready"
      ? reader
      : undefined;
  };
  const start = (target: SpeechTarget) => {
    const dictation = dictationReady(target);
    const reader = voice.read() ? null : missingVoice();
    if (!dictation.ok && !dictation.withoutModel)
      return openSettings("dictation", undefined, dictation.message);
    if (reader === undefined) return openSettings("read-aloud");
    const reached = dictation.ok ? target : dictation.withoutModel;
    if (reached?.ok && (!dictation.ok || reader))
      return openFirstTalk({
        kind: "conversation",
        machine,
        target: reached,
        model: !dictation.ok,
        voice: reader,
        start,
      });
    const dictated = finishOngoing();
    if (!dictated) return setActive(session);
    let closed = false;
    const stop = background?.onClosed(() => {
      closed = true;
    });
    void dictated.then(() => {
      stop?.();
      if (!closed && inView(session)) setActive(session);
    });
  };
  return () => start(speech());
}

/** The answer in the newest page of the timeline, which holds only the end of a long turn. */
function lastAnswer(
  items: Awaited<ReturnType<SessionSource["fetchTimeline"]>>["items"],
  before: number | undefined,
) {
  const boundary = items.findLastIndex(
    (item) =>
      startsTurn(item) ||
      (before !== undefined && item.seq <= before) ||
      (item.kind === "compaction" && !item.automatic),
  );
  const turn = items.slice(boundary + 1);
  const ended = turn.findLast((item) => item.kind === "turn-end");
  const answer = turn.findLast((item) => item.kind === "agent" && item.text.trim());
  return {
    answer: answer?.kind === "agent" ? { text: answer.text, item: answer.id } : null,
    outcome:
      ended?.kind === "turn-end"
        ? ended.outcome === "failed"
          ? ("failed" as const)
          : ("stopped" as const)
        : ("done" as const),
  };
}

/** Tells the conversation of the session's turns and requests. Returns a stop. */
export function follow(
  conversation: Pick<
    Conversation,
    "end" | "turnStarted" | "turnEnded" | "requestOpened" | "requestClosed"
  >,
  source: SessionSource,
  id: string,
  /** Whether it started the session, so that a turn that is over already is told too. */
  startedHere = false,
) {
  const find = () => source.getState()?.sessions.find((item) => item.id === id);
  let running = startedHere || (!!find() && agentRunning(find()!));
  let request: string | null = null;
  let closed = false;
  let turns = 0;
  let before: number | undefined;
  const check = () => {
    const session = find();
    if (!session || session.archivedAt !== null) return conversation.end("The session is gone.");
    const now = agentRunning(session);
    if (now && !running) {
      before = source.timelinePosition(id);
      turns++;
      conversation.turnStarted();
    }
    if (!now && running) {
      const ended = turns;
      const position = before;
      void source.fetchTimeline(id).then((page) => {
        if (closed || (turns !== ended && request !== null)) return;
        conversation.turnEnded(lastAnswer(page.items, position));
        if (turns !== ended && running) conversation.turnStarted();
      });
    }
    running = now;
    const open = session.state === "needs-you" ? session.request.id : null;
    if (open === request) return;
    if (request) conversation.requestClosed(request);
    request = open;
    if (open)
      void source.requestDetails(id, open).then((outcome) => {
        if (!closed && request === open && outcome.ok) conversation.requestOpened(outcome.value);
      });
  };
  const stop = source.subscribe(check);
  check();
  return () => {
    closed = true;
    stop();
  };
}

function guard(conversation: Conversation, source: SessionSource, desktop: Desktop) {
  const stops = [
    source.subscribeConnection(() => {
      const status = source.getConnection();
      if (status.source === "server" && !status.live) conversation.end("Lost the connection.");
    }),
    desktop.linux?.background?.onClosed(() => conversation.end()),
    desktop.window?.onScreenLock?.(() =>
      conversation.end("The screen locked or the computer went to sleep."),
    ),
  ];
  return () => {
    for (const stop of stops) stop?.();
  };
}

/** What a conversation needs to know of the place it is in. */
interface Setting {
  running: boolean;
  agent: string | null | undefined;
  project: string | null | undefined;
  session: ConversationSession;
  /** Tells the conversation what happens there. Returns a stop. */
  follow?: (conversation: Conversation) => () => void;
}

/**
  The quiet panel above the message box while a voice conversation is on in `session`. `onSent`
  runs as each spoken message goes out, as it does for a typed one.
*/
export function ConversationPanel({
  session: { id },
  capabilities: { steer },
  onSent,
  onClosed,
}: {
  session: Session;
  capabilities: AgentCapabilities;
  onSent: () => void;
  /** Runs when the panel goes away while nothing else holds the focus. */
  onClosed: () => void;
}) {
  const source = useSource();
  const followUp = useFollowUpDelivery(useConnection(), steer);
  const latest = useRef({ followUp, onSent });
  latest.current = { followUp, onSent };
  const read = (startedHere: boolean): Setting => {
    const find = () => source.getState()?.sessions.find((item) => item.id === id);
    const current = find();
    return {
      running: startedHere || (!!current && agentRunning(current)),
      agent: current?.agent,
      project: current?.project,
      session: {
        async send(text) {
          const now = find();
          if (!now) return "The session is gone.";
          const blocked = worktreeBlock(now);
          if (blocked) return blocked;
          if (now.worktree && now.worktree.state !== "ready")
            return "The worktree is not ready yet.";
          const { followUp, onSent } = latest.current;
          onSent();
          const outcome = await source.send(id, text, agentRunning(now) ? followUp : "start");
          return outcome.ok ? null : outcome.failure.message;
        },
        async answer(request, answer) {
          const outcome = await source.answer(id, request, answer);
          return outcome.ok ? null : outcome.failure.message;
        },
      },
      follow: (conversation) => follow(conversation, source, id, startedHere),
    };
  };
  return <RunningConversation key={id} id={id} read={read} onClosed={onClosed} />;
}

/**
  The panel on the New session page. `start` starts a session with what was said, and resolves to
  null or to why it did not start.
*/
export function NewConversationPanel({
  waiting,
  agent,
  project,
  start,
  onClosed,
}: {
  waiting: boolean;
  agent: string | null;
  project: string | null;
  start: (text: string) => Promise<string | null>;
  onClosed: () => void;
}) {
  const latest = useRef(start);
  latest.current = start;
  const read = (): Setting => ({
    running: false,
    agent,
    project,
    session: { send: (text) => latest.current(text), answer: async () => null },
    follow: (conversation) => {
      newConversation = conversation;
      return () => {
        newConversation = undefined;
      };
    },
  });
  return (
    <RunningConversation id={beforeSession} waiting={waiting} read={read} onClosed={onClosed} />
  );
}

function RunningConversation({
  id,
  waiting = false,
  read,
  onClosed,
}: {
  id: string;
  waiting?: boolean;
  /** Read once, when the conversation begins. */
  read: (startedHere: boolean) => Setting;
  onClosed: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const closed = useRef(onClosed);
  closed.current = onClosed;
  const unmounting = useRef(false);
  useEffect(
    () => () => {
      unmounting.current = true;
      if (unfocused()) closed.current();
    },
    [],
  );
  const ended = useSyncExternalStore(subscribeActive, readEndedNote, readEndedNote);
  const source = useSource();
  const own = useDictationSource();
  const speech = useSpeechTarget(source.machineId ?? localMachine);
  const tools = useReadAloud();
  const voice = useRef<() => VoiceRequest | null>(() => null);
  voice.current = useVoice(source.machineId ?? localMachine).read;
  const desktop = useDesktop();
  const setting = useRef(read);
  setting.current = read;
  const [conversation, setConversation] = useState<Conversation | null>(null);

  useEffect(() => {
    if (readEndedNote() !== null) return;
    const ready = dictationReady(speech());
    if (!tools || !ready.ok) {
      setActive(null);
      if (!ready.ok) openSettings("dictation");
      return;
    }
    const finished = beginActivity("dictation");
    const started = startedIn?.id === id ? startedIn : null;
    const pending = started?.pending;
    startedIn = null;
    const { running, agent, project: at, session, follow } = setting.current(started !== null);
    const project = at && (source.forMachine ? splitId(at)!.id : at);
    const options: ConversationOptions = {
      newSession: id === beforeSession,
      running,
      ...(started && { controls: started.controls }),
      settings: readConversationSettings,
      ears: microphoneEars(ready.source.microphone, ready.source),
      transcriber: dictationTranscriber(ready.source, ready.machine, () =>
        dictationParams(own, ready, project, agent),
      ),
      mouth: playerMouth(tools.player, id, () => voice.current()),
      timer: {
        after(ms, run) {
          const timer = setTimeout(run, ms);
          return () => clearTimeout(timer);
        },
      },
      session,
    };
    const conversation = pending ?? createConversation(options);
    pending?.continueIn(options);
    setConversation(conversation);
    const unguard = guard(conversation, source, desktop);
    const unfollow = follow?.(conversation);
    const ended = conversation.subscribe(() => {
      if (conversation.state().ended && !conversation.state().note) setActive(null);
    });
    return () => {
      ended();
      unguard();
      unfollow?.();
      const note = conversation.state().ended
        ? conversation.state().note
        : !unmounting.current
          ? changedNote
          : id === beforeSession
            ? null
            : leftNote;
      if (id === beforeSession && startedIn && conversation.hasPendingSpeech()) {
        startedIn.pending = conversation;
        queueMicrotask(() => {
          if (startedIn?.pending === conversation) setActive(null);
        });
      } else conversation.end();
      finished?.();
      setConversation(null);
      if (active === id) {
        if (note) keepEnded(note);
        else setActive(null);
      }
    };
  }, [id, source, own, speech, tools, desktop]);

  useLayoutEffect(() => {
    conversation?.setWaiting(waiting);
  }, [conversation, waiting]);

  const state = useSyncExternalStore(
    conversation?.subscribe ?? subscribeActive,
    () => conversation?.state() ?? null,
    () => conversation?.state() ?? null,
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("[role=dialog],[role=alertdialog],[role=menu],[role=listbox]"))
        return;
      setActive(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const shown = state !== null;
  useEffect(() => {
    if (shown && unfocused()) panel.current?.querySelector("button")?.focus();
  }, [shown]);

  return (
    <Panel
      state={ended === null ? state : { ...endedState, note: ended }}
      conversation={ended === null ? conversation : null}
      panel={panel}
    />
  );
}

function Hearing({ feed, noted }: { feed: SoundFeed; noted: boolean }) {
  const unheard = useUnheard(feed, true);
  return (
    <>
      <span className="flex min-w-0 shrink-999 items-center overflow-hidden">
        <SoundBars feed={feed} />
      </span>
      {unheard && !noted && <span className="min-w-0 truncate text-muted">{unheard}</span>}
    </>
  );
}

function Panel({
  state,
  conversation,
  panel,
}: {
  state: ConversationState | null;
  conversation: Conversation | null;
  panel: RefObject<HTMLElement | null>;
}) {
  if (!state) return null;
  const label = state.ended ? "Ended" : state.paused ? "Paused" : phaseLabels[state.phase];
  return (
    <section
      ref={panel}
      aria-label="Voice conversation"
      data-phase={state.ended ? "ended" : state.paused ? "paused" : state.phase}
      className="box-row flex items-center gap-2"
    >
      <span aria-live="polite" className="flex min-w-0 flex-1 items-center gap-2">
        <span className="shrink-0 font-medium">{label}</span>
        {conversation &&
          state.phase === "listening" &&
          !state.paused &&
          !state.muted &&
          !state.ended && <Hearing feed={conversation.sound} noted={!!state.note} />}
        {state.muted && !state.ended && <span className="text-muted">Muted</span>}
        {state.note && (
          <span
            className={state.ended ? "min-w-0 truncate text-error" : "min-w-0 truncate text-muted"}
            title={state.note}
          >
            {state.note}
          </span>
        )}
      </span>
      {!state.ended && (
        <>
          <IconButton
            label="Mute"
            icon={state.muted ? <MicOff /> : <Mic />}
            pressed={state.muted}
            onPressedChange={(muted) => (muted ? conversation?.mute() : conversation?.unmute())}
          />
          <IconButton
            label={state.paused ? "Resume" : "Pause"}
            icon={state.paused ? <Play /> : <Pause />}
            onClick={() => (state.paused ? conversation?.resume() : conversation?.pause())}
          />
        </>
      )}
      <IconButton
        label={state.ended ? "Close" : "End"}
        icon={<X />}
        onClick={() => setActive(null)}
      />
    </section>
  );
}
