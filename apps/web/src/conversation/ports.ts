import { errorCode, type Params } from "@whaleshark/protocol";
import type { Microphone } from "../dictation/microphone";
import { busyMessage, encodePcm, maxInFlight, microphoneFailure } from "../dictation/record";
import type { DictationEvent, DictationSource } from "../dictation/source";
import { type Player, type ReadTarget, type VoiceRequest } from "../read-aloud";
import type { Ears, Mouth, Said, Transcriber, Transcription } from "./conversation";
import type { Failure } from "../sessions";
import { readSavedSetting } from "../saved-settings/store";

/** The microphone with the browser engine's echo cancellation. */
export function microphoneEars(
  microphone: Microphone,
  source: Pick<DictationSource, "microphoneDenied">,
): Ears {
  return {
    async open(chunk, lost) {
      const abort = new AbortController();
      let stop: () => Promise<void>;
      try {
        stop = await microphone.start(
          readSavedSetting("dictation.microphone"),
          chunk,
          lost,
          abort.signal,
          true,
        );
      } catch (error) {
        throw new Error(await microphoneFailure(source, error));
      }
      return () => {
        abort.abort();
        void stop().catch(() => {});
      };
    },
  };
}

const lostText = (machine: string) => `Lost the connection to ${machine}.`;

/**
  Turns each message into text with dictation on `machine`. Audio is sent in order as it comes, a
  few pieces at once, and is not kept once sent.
*/
export function dictationTranscriber(
  source: DictationSource,
  machine: string,
  params: () => Params<"dictation.begin">,
): Transcriber {
  const problem = ({ code, message }: Failure) =>
    code === "connection_lost" ? lostText(machine) : message;
  return {
    begin(): Transcription {
      let dictation: string | undefined;
      let failure: string | undefined;
      let cancelled = false;
      let seq = 0;
      let inFlight = 0;
      let drained: (() => void) | undefined;
      const waiting: Int16Array[] = [];
      const pieces = new Map<number, string>();
      const early: DictationEvent[] = [];
      let settle: { done: (text: string) => void; failed: (message: string) => void } | undefined;
      const ended = new Promise<string>((done, failed) => {
        settle = { done, failed: (message) => failed(new Error(message)) };
      });
      const unsubscribe = source.subscribe(() => {
        if (source.state().status === "unavailable") settle?.failed(lostText(machine));
      });
      void ended.catch(() => {}).then(unsubscribe);

      function onEvent(event: DictationEvent) {
        if (dictation === undefined) return void early.push(event);
        if (event.data.dictation !== dictation) return;
        if (event.name === "dictation.text" || event.name === "dictation.revised")
          pieces.set(event.data.piece, event.data.text.replace(/\p{Cc}/gu, " "));
        else if (event.name === "dictation.ended") {
          if (event.data.message !== null) settle?.failed(event.data.message);
          else
            settle?.done(
              [...pieces.entries()]
                .sort(([a], [b]) => a - b)
                .map(([, text]) => text.trim())
                .filter(Boolean)
                .join(" "),
            );
        }
      }

      function pump() {
        if (dictation === undefined) return;
        if (cancelled || failure) waiting.length = 0;
        while (inFlight < maxInFlight && waiting.length) {
          inFlight++;
          const pcm = encodePcm(waiting.shift()!);
          void source.audio({ dictation, seq: seq++, pcm }).then((reply) => {
            inFlight--;
            if (!reply.ok) failure ??= problem(reply.failure);
            pump();
          });
        }
        if (!inFlight && !waiting.length) drained?.();
      }

      const started = source.begin(onEvent, params()).then((reply) => {
        if (!reply.ok) {
          const { code, message } = reply.failure;
          failure = code === errorCode.dictationBusy ? busyMessage(machine) : message;
          waiting.length = 0;
          return;
        }
        dictation = reply.value.dictation;
        if (cancelled) return void source.cancel(dictation);
        pump();
        for (const event of early.splice(0)) onEvent(event);
      });

      return {
        audio(pcm) {
          if (cancelled || failure) return;
          waiting.push(pcm);
          pump();
        },
        async finish() {
          await started;
          await new Promise<void>((resolve) => {
            drained = resolve;
            if (dictation === undefined) resolve();
            else pump();
          });
          if (failure) throw new Error(failure);
          const finished = await source.finish(dictation!);
          if (!finished.ok) throw new Error(problem(finished.failure));
          return ended;
        },
        cancel() {
          cancelled = true;
          unsubscribe();
          waiting.length = 0;
          if (dictation !== undefined) void source.cancel(dictation);
        },
      };
    },
  };
}

/** Says text with the voice chosen for reading aloud, through the app's one player. */
export function playerMouth(
  player: Player,
  session: string,
  voice: () => VoiceRequest | null,
): Mouth {
  let stopping = false;
  return {
    say(units, item = "conversation") {
      const target: ReadTarget = { session, item };
      const chosen = voice();
      if (!chosen) return Promise.resolve({ failure: "The voice for reading aloud is not ready." });
      return new Promise<Said>((resolve) => {
        let begun = false;
        const unsubscribe = player.subscribe(() => {
          const state = player.state();
          if (state.target === target) {
            begun = true;
            if (state.status !== "idle") return;
            unsubscribe();
            return resolve(state.failure ? { failure: state.failure } : "done");
          }
          if (!begun && state.status === "idle" && !state.failure) return;
          unsubscribe();
          resolve(stopping ? "stopped" : "done");
        });
        stopping = false;
        player.play({
          target,
          units,
          ...chosen,
        });
      });
    },
    stop() {
      stopping = true;
      player.stop();
    },
    pause: () => player.pause(),
    resume: () => player.resume(),
  };
}
