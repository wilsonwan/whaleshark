import { LoaderCircle, Mic, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { begin } from "../update";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { SoundBars } from "../ui/SoundBars";
import { dictationMessage, unavailableLines } from "./display";
import { ongoingSound, startOngoing, usedHere } from "./ongoing";
import { joinPieces } from "./pieces";
import { type SpeechTarget, useSessionSpeechTarget } from "./place";
import { busyMessage, record, type Recording } from "./record";
import { useUnheard } from "./sound";

const tryLine = "Click and say something to try it";

interface Trial {
  phase: "listening" | "writing" | "over";
  words: string;
  problem?: string;
  /** What the person has to do before it can be tried. Nothing failed then. */
  first?: string;
}

const failed = (problem: string): Trial => ({ phase: "over", words: "", problem });
const waitsFor = (first: string): Trial => ({ phase: "over", words: "", first });

/** Why the chosen place cannot take a dictation now, or undefined when it can. */
function obstacle(target: Extract<SpeechTarget, { ok: true }>): string | undefined {
  const status = target.source.state();
  if (status.status === "unavailable") return unavailableLines[status.reason];
  const { cloud, dictating, model, models } = status.state;
  if ((target.engine ?? cloud?.provider ?? "local") === "local") {
    const chosen = models.find(({ id }) => id === model);
    if (!chosen) return unavailableLines.unreadable;
    if (chosen.download.state !== "ready") return `Download ${chosen.name} to try it.`;
  }
  return dictating && !usedHere(target.source) ? busyMessage(target.name) : undefined;
}

/** Turns speech into text where the settings say, and shows it here instead of in a message. */
function useTrial() {
  const readTarget = useSessionSpeechTarget();
  const [trial, setTrial] = useState<Trial>();
  const running = useRef<Recording>(undefined);
  useEffect(() => () => running.current?.cancel(), []);

  function start() {
    const target = readTarget();
    if (!target.ok) return setTrial(waitsFor(target.message));
    const inTheWay = obstacle(target);
    if (inTheWay !== undefined) return setTrial(waitsFor(inTheWay));
    const finished = begin("dictation");
    if (!finished) return;
    const pieces = new Map<number, string>();
    let preview = "";
    const words = () => joinPieces([...pieces.values(), preview]);
    const update = (change: Partial<Trial>) => setTrial((now) => now && { ...now, ...change });
    const end = (next: Trial | undefined) => {
      running.current = undefined;
      finished();
      ongoing.end();
      setTrial(next);
    };
    const ongoing = startOngoing({
      dictation: target.source,
      finish: () => recording.finish(),
    });
    const recording = record(target.source, {
      machine: target.name,
      params: target.engine ? { engine: target.engine } : {},
      ...(ongoing.ready && { ready: ongoing.ready }),
      sound: ongoing.sound,
      started: () => {},
      notice: () => {},
      preview: (committed, tentative) => {
        preview = committed + tentative;
        update({ words: words() });
      },
      text: (piece, text, revised) => {
        if (!revised) preview = "";
        pieces.set(piece, text);
        update({ words: words() });
      },
      transcribing: () => update({ phase: "writing" }),
      missing: (reason) => end(failed(dictationMessage(reason))),
      ended: (reason, failure, _code, cleanUp) => {
        if (reason === "cancelled") return end(undefined);
        const heard = words();
        const problem = reason === "error" ? (failure ?? "Dictation failed.") : cleanUp;
        if (problem === undefined && !heard) return end(failed("Nothing was heard."));
        end({
          phase: "over",
          words: heard,
          ...(problem !== undefined && { problem: dictationMessage(problem) }),
        });
      },
    });
    running.current = recording;
    setTrial({ phase: "listening", words: "" });
  }

  return { trial, start, stop: () => running.current?.finish() };
}

const icons = {
  listening: <Square aria-hidden className="size-3.5 fill-current" />,
  writing: <LoaderCircle aria-hidden className="size-5 motion-safe:animate-spin" />,
  over: <Mic aria-hidden className="size-5" />,
};

/** Lets a person hear what the settings below make of their speech, before they rely on it. */
export function TryDictation() {
  const { trial, start, stop } = useTrial();
  const { phase, words, problem, first }: Trial = trial ?? { phase: "over", words: "" };
  const listening = phase === "listening";
  const writing = phase === "writing";
  const unheard = useUnheard(ongoingSound, listening);
  const hint = listening
    ? (unheard ?? "Listening")
    : problem === undefined && !writing && (first ?? tryLine);
  return (
    <section aria-label="Try it" className="flex min-h-12 items-center gap-3.5">
      <button
        type="button"
        aria-label={listening ? "Stop" : "Try dictation"}
        aria-disabled={writing || undefined}
        onClick={() => {
          if (listening) stop();
          else if (!writing) start();
        }}
        className={cx(
          "flex size-12 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg",
          "transition-colors not-aria-disabled:hover:bg-accent-hover",
        )}
      >
        {icons[phase]}
      </button>
      {listening && <SoundBars feed={ongoingSound} />}
      <div className="min-w-0 flex-1 text-ui wrap-anywhere">
        <p aria-live={trial && "polite"} className={cx("empty:hidden", !words && "text-muted")}>
          {words || hint}
        </p>
        {problem !== undefined && (
          <p role="alert" className="text-small text-error">
            <Revealed text={problem} />
          </p>
        )}
      </div>
    </section>
  );
}
