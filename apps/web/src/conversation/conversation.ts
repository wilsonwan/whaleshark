import type { SpokenUnit } from "../read-aloud";
import type { Answer, Request } from "../requests/model";
import { answerUnits, type ReadLength } from "./answer";
import { askAgain, heardAnswer, spokenRequest, type VoiceAnswer } from "./requests";
import { createSoundFeed } from "../dictation";
import { createVoiceActivity, type VoiceActivityOptions } from "./voice-activity";
import { sampleRateHz } from "../dictation/pcm";

export type Phase = "listening" | "writing" | "working" | "speaking";

/** A microphone that cancels the app's own voice. Sound goes nowhere but `chunk`. */
export interface Ears {
  /** Opens the microphone. Resolves to a close, or rejects with what to tell the person. */
  open(
    chunk: (pcm: Int16Array, capturedAtMs?: number) => void,
    lost: () => void,
  ): Promise<() => void>;
}

/** One message being turned into text. */
export interface Transcription {
  audio(pcm: Int16Array): void;
  /** Resolves to the text, or rejects with what to tell the person. */
  finish(): Promise<string>;
  cancel(): void;
}

export interface Transcriber {
  begin(voiceReply?: boolean): Transcription;
}

export type Said = "done" | "stopped" | { failure: string };

export interface Mouth {
  /** Says the units, for the answer `item` when it reads one. */
  say(units: readonly SpokenUnit[], item?: string): Promise<Said>;
  stop(): void;
  pause(): void;
  resume(): void;
}

/** The session the conversation is in. Each resolves to null, or to what went wrong. */
export interface ConversationSession {
  /** Sends a message, or hands it to the running turn as typed text would be. */
  send(text: string): Promise<string | null>;
  answer(request: string, answer: Answer): Promise<string | null>;
}

export interface Timer {
  after(ms: number, run: () => void): () => void;
}

export interface ConversationState {
  phase: Phase;
  muted: boolean;
  paused: boolean;
  ended: boolean;
  /** The last thing worth showing besides the phase: a failure, or that an answer is on screen. */
  note: string | null;
}

interface BufferedSpeech {
  text?: string;
  pieces: Int16Array[];
  complete: boolean;
}

export interface ConversationOptions {
  controls?: Pick<ConversationState, "muted" | "paused">;
  newSession?: boolean;
  ears: Ears;
  transcriber: Transcriber;
  mouth: Mouth;
  session: ConversationSession;
  timer: Timer;
  settings: () => { pauseMs: number; read: ReadLength };
  /** Whether a turn already runs when the conversation starts. */
  running: boolean;
}

/** How long a turn runs before the conversation says that it started. */
export const longWorkMs = 4000;
export const startedLine = "Working on it. I will read the answer when it is done.";
export const stoppedLine = "The turn stopped.";
export const failedLine = "The turn failed. The reason is on screen.";
export const nothingToReadLine = "The answer is on screen.";
export const onScreenLine = "Answer on screen.";
export const clickNote = "Answer on screen to go on.";
const startMs = 160;
const strictStartMs = 400;
const prerollMs = 600;
const maxUnclear = 2;

const line = (text: string): SpokenUnit[] => [{ text, leaf: -1 }];
type TurnOutcome = "done" | "stopped" | "failed";

/**
  A voice conversation in one session: it listens, turns what is said into text when the person
  pauses, sends it, reads the answer, and listens again. It keeps no sound once a message is
  sent or dropped.
*/
export function createConversation(options: ConversationOptions) {
  const listeners = new Set<() => void>();
  const sound = createSoundFeed();
  let state: ConversationState = {
    phase: options.running ? "working" : "listening",
    muted: options.controls?.muted ?? false,
    paused: options.controls?.paused ?? false,
    ended: false,
    note: null,
  };
  let running = options.running;
  let waiting = false;
  let activity = makeActivity();
  let close: (() => void) | undefined;
  let opening = 0;
  let preroll: Int16Array[] = [];
  let prerollSamples = 0;
  let current: Transcription | undefined;
  let finishing: Transcription | undefined;
  const buffered: BufferedSpeech[] = [];
  let interrupted:
    | {
        request: string;
        messages: BufferedSpeech[];
        finishing?: Transcription;
        text?: string;
      }
    | undefined;
  let sending: Promise<string | null> | undefined;
  let speaking = 0;
  let replyFromMs = 0;
  let announced = false;
  let stopLongWork: (() => void) | undefined;
  let awaiting: { request: string; answer: VoiceAnswer; unclear: number } | undefined;
  let blockedBy: string | undefined;
  /** The request being read aloud. */
  let reading: string | undefined;
  let heldAnswer: { text: string; item: string; outcome: TurnOutcome } | undefined;
  let heldSpeech:
    | { units: readonly SpokenUnit[]; after: Phase; item?: string; request?: string }
    | undefined;

  function answerSpeech(answer: { text: string; outcome: TurnOutcome }) {
    const units = answerUnits(answer.text, options.settings().read);
    if (answer.outcome === "done") return units.length ? units : line(nothingToReadLine);
    return [...units, ...line(answer.outcome === "failed" ? failedLine : stoppedLine)];
  }

  function makeActivity() {
    const settings: VoiceActivityOptions = {
      pauseMs: options.settings().pauseMs,
      startMs,
      strictStartMs,
    };
    return createVoiceActivity(settings);
  }

  function set(change: Partial<ConversationState>) {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }

  const restingPhase = (): Phase =>
    awaiting ? "listening" : running || blockedBy ? "working" : "listening";

  function wantsEars() {
    return !state.ended && !state.muted && !state.paused && !waiting && !blockedBy;
  }

  /** Says it, or keeps it until what the person is saying turns out to be nothing. */
  function sayNext(units: readonly SpokenUnit[], item?: string) {
    if (current || buffered.length || state.phase === "writing")
      heldSpeech = { units, after: "listening", item };
    else void say(units, "listening", item);
  }

  function sayHeld() {
    const held = heldSpeech;
    heldSpeech = undefined;
    if (held) void say(held.units, held.after, held.item, held.request);
  }

  function drop(keepComplete = false) {
    if (!keepComplete || !waiting) {
      finishing?.cancel();
      finishing = undefined;
    }
    if (!keepComplete) buffered.length = 0;
    else if (!buffered.at(-1)?.complete) buffered.pop();
    current?.cancel();
    current = undefined;
    activity.reset();
    preroll = [];
    prerollSamples = 0;
  }

  function shut(keepMessages = false) {
    if (interrupted && !keepMessages) {
      interrupted.finishing?.cancel();
      interrupted = { request: interrupted.request, messages: [] };
    }
    opening++;
    close?.();
    close = undefined;
    drop(keepMessages);
    if (state.phase === "writing") set({ phase: restingPhase() });
  }

  async function listen() {
    if (!wantsEars() || close) return;
    const token = ++opening;
    if (!awaiting) activity = makeActivity();
    try {
      const release = await options.ears.open(chunk, () => end("The microphone stopped."));
      if (token !== opening || !wantsEars()) return release();
      close = release;
    } catch (error) {
      if (token === opening)
        end(error instanceof Error ? error.message : "The microphone stopped.");
    }
  }

  function keep(pcm: Int16Array) {
    preroll.push(pcm);
    prerollSamples += pcm.length;
    const limit = (prerollMs * sampleRateHz) / 1000 + pcm.length;
    while (prerollSamples > limit && preroll.length > 1) prerollSamples -= preroll.shift()!.length;
  }

  function chunk(pcm: Int16Array, capturedAtMs?: number) {
    if (!close || state.ended) return;
    const strict = state.phase === "speaking";
    if (awaiting && capturedAtMs !== undefined && capturedAtMs < replyFromMs) {
      pcm = pcm.subarray(Math.ceil(((replyFromMs - capturedAtMs) * sampleRateHz) / 1000));
      if (!pcm.length) return;
    }
    const events = activity.feed(pcm, strict);
    if (strict && awaiting) return;
    keep(pcm);
    const last = buffered.at(-1);
    if (last && !last.complete) last.pieces.push(pcm);
    else current?.audio(pcm);
    sound.hear(pcm);
    for (const event of events) {
      if (event.kind === "start") heard();
      else if (buffered.length) buffered.at(-1)!.complete = true;
      else void spoken();
    }
  }

  function heard() {
    if (current) return;
    if (state.phase === "speaking") {
      speaking++;
      options.mouth.stop();
    }
    const pieces = preroll;
    preroll = [];
    prerollSamples = 0;
    if (awaiting) {
      buffered.length = 0;
      finishing?.cancel();
      finishing = undefined;
    }
    if (finishing || interrupted?.finishing || (!awaiting && (sending || interrupted)))
      buffered.push({ pieces, complete: false });
    else begin(pieces, null);
  }

  function begin(pieces: Int16Array[], note: string | null) {
    current = options.transcriber.begin(!!awaiting);
    for (const piece of pieces) current.audio(piece);
    set({ phase: "listening", note });
  }

  function nextSpeech() {
    if (current || finishing) return;
    const next = buffered.shift();
    if (!next) return;
    if (next.text) return void send(next.text);
    begin(next.pieces, state.note);
    if (next.complete) void spoken();
  }

  async function spoken() {
    const transcription = current;
    if (!transcription) return;
    current = undefined;
    finishing = transcription;
    if (waiting) shut(true);
    set({ phase: "writing" });
    let text: string;
    try {
      text = (await transcription.finish()).trim();
    } catch (error) {
      if ((finishing === transcription || interrupted?.finishing === transcription) && !state.ended)
        end(error instanceof Error ? error.message : "Speech could not be turned into text.");
      return;
    }
    if (interrupted?.finishing === transcription) {
      interrupted.finishing = undefined;
      interrupted.text = text;
      if (awaiting) nextSpeech();
      return;
    }
    if (finishing !== transcription || state.ended) return;
    finishing = undefined;
    if (options.newSession && sending) {
      if (text) buffered.unshift({ text, pieces: [], complete: true });
      return;
    }
    if (!text) {
      if (buffered.length) return nextSpeech();
      set({ phase: restingPhase() });
      return sayHeld();
    }
    heldSpeech = undefined;
    if (awaiting) return answer(awaiting, text);
    return send(text);
  }

  function send(text: string) {
    return trackSend(options.session.send(text));
  }

  async function trackSend(sent: Promise<string | null>) {
    set({ phase: "working" });
    sending = sent;
    const failure = await sent;
    if (sending !== sent || state.ended || (options.newSession && !failure)) return;
    sending = undefined;
    if (interrupted) {
      if (failure) set({ note: failure });
      return;
    }
    if (failure) set({ phase: restingPhase(), note: failure });
    else if (!running) turnStarted();
    nextSpeech();
  }

  async function answer(asked: NonNullable<typeof awaiting>, text: string) {
    const settled = heardAnswer(asked.answer, text);
    if (!settled) {
      asked.unclear++;
      if (asked.unclear >= maxUnclear) {
        awaiting = undefined;
        waitForClick(asked.request);
        return say(line(onScreenLine), "working", undefined, asked.request);
      }
      return say(line(askAgain(asked.answer)), "listening", undefined, asked.request);
    }
    awaiting = undefined;
    set({ phase: "working" });
    const failure = await options.session.answer(asked.request, settled);
    if (failure && !state.ended) set({ note: failure });
  }

  async function say(units: readonly SpokenUnit[], after: Phase, item?: string, request?: string) {
    if (state.paused && units.length) {
      heldSpeech = { units, after, item, request };
      return;
    }
    const token = ++speaking;
    if (!units.length) return set({ phase: after === "listening" ? restingPhase() : after });
    reading = request;
    set({ phase: "speaking" });
    const said = await options.mouth.say(units, item);
    if (token !== speaking || state.ended) return;
    if (request && awaiting?.request === request) {
      if (said === "done") {
        replyFromMs = performance.now();
        drop();
      } else {
        awaiting = undefined;
        waitForClick(request);
      }
    }
    if (typeof said === "object" && (!request || request !== blockedBy))
      set({ note: said.failure });
    set({ phase: current ? state.phase : after === "listening" ? restingPhase() : after });
  }

  function turnStarted() {
    running = true;
    announced = false;
    stopLongWork?.();
    stopLongWork = options.timer.after(longWorkMs, () => {
      stopLongWork = undefined;
      if (!running || announced || state.ended || current || awaiting || blockedBy) return;
      announced = true;
      if (state.phase === "working") void say(line(startedLine), "working");
    });
    if (state.phase !== "speaking" && state.phase !== "writing") set({ phase: "working" });
  }

  function waitForClick(request: string) {
    blockedBy = request;
    shut(true);
    set({ note: clickNote });
  }

  function end(note?: string) {
    if (state.ended) return;
    stopLongWork?.();
    speaking++;
    options.mouth.stop();
    shut();
    set({ ended: true, note: note ?? null });
  }

  void listen();

  return {
    trackSend,
    hasPendingSpeech: () => !!current || !!finishing || buffered.length > 0,
    continueIn(next: ConversationOptions) {
      options = next;
      running = next.running;
      sending = undefined;
      nextSpeech();
    },
    state: () => state,
    /** What the microphone hears. */
    sound: { subscribe: sound.subscribe },
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** A turn began, from this conversation or elsewhere. */
    turnStarted() {
      if (!running && !state.ended) turnStarted();
    },
    /** The turn ended with this answer, or none when it stopped or failed. */
    turnEnded(result: {
      answer: { text: string; item: string } | null;
      outcome: "done" | "stopped" | "failed";
    }) {
      if (!running || state.ended) return;
      running = false;
      stopLongWork?.();
      stopLongWork = undefined;
      awaiting = undefined;
      if (result.answer) {
        const answer = { ...result.answer, outcome: result.outcome };
        if (state.paused) heldAnswer = answer;
        else sayNext(answerSpeech(answer), answer.item);
        return;
      }
      if (result.outcome !== "done")
        sayNext(line(result.outcome === "failed" ? failedLine : stoppedLine));
      else if (!current && state.phase !== "writing") set({ phase: restingPhase() });
    },
    /** A request of the session's agent opened. Only the request read last can be answered aloud. */
    requestOpened(request: Request | { id: string; kind: "unavailable" }) {
      if (state.ended) return;
      const spoken =
        request.kind === "unavailable"
          ? { text: onScreenLine, answer: null }
          : spokenRequest(request);
      if (!interrupted) {
        interrupted = {
          request: request.id,
          messages: buffered.filter((message) => message.complete),
          finishing,
        };
        finishing = undefined;
      } else interrupted.request = request.id;
      drop();
      heldSpeech = undefined;
      awaiting = spoken.answer
        ? { request: request.id, answer: spoken.answer, unclear: 0 }
        : undefined;
      if (!spoken.answer) waitForClick(request.id);
      void say(line(spoken.text), spoken.answer ? "listening" : "working", undefined, request.id);
    },
    requestClosed(id: string) {
      if (state.ended) return;
      if (heldSpeech?.request === id) heldSpeech = undefined;
      const unanswered = awaiting?.request === id;
      const blocking = blockedBy === id;
      if (interrupted?.request !== id) return;
      const held = interrupted;
      interrupted = undefined;
      if (unanswered) {
        awaiting = undefined;
        drop();
      }
      if (blocking) blockedBy = undefined;
      if (state.phase === "speaking" && reading === id) {
        speaking++;
        options.mouth.stop();
        set({ phase: restingPhase() });
      } else if (state.phase !== "speaking") set({ phase: restingPhase() });
      if (state.note === clickNote) set({ note: null });
      void listen();
      buffered.unshift(...held.messages);
      if (held.finishing) {
        finishing = held.finishing;
        set({ phase: "writing" });
      } else if (held.text) void send(held.text);
      else if (!sending) nextSpeech();
    },
    setWaiting(value: boolean) {
      if (waiting === value || state.ended) return;
      waiting = value;
      if (!waiting) void listen();
      else if (!current) shut(true);
    },
    mute() {
      if (state.muted || state.ended) return;
      set({ muted: true });
      shut();
      if (!state.paused) sayHeld();
    },
    unmute() {
      if (!state.muted || state.ended) return;
      set({ muted: false });
      void listen();
    },
    pause() {
      if (state.paused || state.ended) return;
      set({ paused: true });
      options.mouth.pause();
      shut();
    },
    resume() {
      if (!state.paused || state.ended) return;
      set({ paused: false });
      options.mouth.resume();
      const held = heldAnswer;
      heldAnswer = undefined;
      if (held && !heldSpeech?.request) {
        heldSpeech = undefined;
        void say(answerSpeech(held), "listening", held.item);
      } else sayHeld();
      void listen();
    },
    end: (note?: string) => end(note),
  };
}

export type Conversation = ReturnType<typeof createConversation>;
