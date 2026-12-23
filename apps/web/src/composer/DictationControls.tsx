import { LoaderCircle, Mic, Square, X } from "lucide-react";
import { useEffect, useState } from "react";
import { dictationShortcut, ongoingSound } from "../dictation";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { SoundBars } from "../ui/SoundBars";
import { Tooltip } from "../ui/Tooltip";
import { hearsMicrophone, type Bar } from "./dictate";
import { useModelLoading } from "./model-loading";

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <span role="timer" className="shrink-0 text-meta text-muted @max-2xs:hidden">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

type Running = Extract<Bar, { kind: "listening" | "transcribing" | "recording" }>;

const running = (bar: Bar | undefined): Running | undefined =>
  bar?.kind === "listening" || bar?.kind === "transcribing" || bar?.kind === "recording"
    ? bar
    : undefined;

function detail(bar: Running) {
  if (bar.kind === "recording") return "Recording to send as it is";
  const place = `${bar.model} on ${bar.machine}`.replace(/\p{Cc}/gu, " ");
  return bar.kind === "transcribing"
    ? `Writing the last words with ${place}`
    : `Listening with ${place}`;
}

function Progress({ bar, loading }: { bar: Running; loading: boolean }) {
  const finishing = bar.kind === "transcribing";
  const waiting = finishing
    ? undefined
    : bar.kind === "listening" && bar.replay
      ? "Turning into text…"
      : loading
        ? "Loading the model…"
        : undefined;
  return (
    <>
      <Tooltip content={detail(bar)}>
        {waiting ? (
          <span className="min-w-0 truncate text-small text-muted motion-safe:animate-breathe">
            {waiting}
          </span>
        ) : (
          <span
            role="img"
            aria-label={detail(bar)}
            className="relative flex min-w-3.75 shrink-999 items-center"
          >
            <span
              className={cx(
                "flex min-w-0 transition-opacity",
                finishing && "opacity-0 delay-(--motion-fast)",
              )}
            >
              <SoundBars feed={ongoingSound} settled={finishing} />
            </span>
            {finishing && (
              <LoaderCircle
                aria-hidden
                data-finishing
                className="absolute inset-0 m-auto size-4 text-accent transition-opacity delay-(--motion-fast) motion-safe:animate-spin starting:opacity-0"
              />
            )}
          </span>
        )}
      </Tooltip>
      {!waiting && !finishing && <Elapsed since={bar.since} />}
    </>
  );
}

const names = { listening: "Stop dictation", recording: "Stop recording" } as const;

/** What a dictation shows and offers in the row of its box: bars, time, Cancel and the microphone. */
export function DictationControls({
  bar,
  disabled,
  records = false,
  onPress,
}: {
  bar: Bar | undefined;
  disabled: boolean;
  /** Whether it records to send the sound as it is. */
  records?: boolean;
  onPress: () => void;
}) {
  const loading = useModelLoading(bar);
  const active = running(bar);
  const listening = hearsMicrophone(bar) ? bar.kind : undefined;
  return (
    <>
      {active && <Progress bar={active} loading={loading} />}
      {active && (
        <IconButton
          label={active.kind === "recording" ? "Cancel recording" : "Cancel dictation"}
          shortcut="Esc"
          icon={<X />}
          onClick={active.kind === "recording" ? active.cancel : active.recording.cancel}
        />
      )}
      <IconButton
        label={listening ? names[listening] : records ? "Record" : "Dictate"}
        shortcut={dictationShortcut}
        icon={listening ? <Square className="size-2.5! fill-current" /> : <Mic />}
        disabled={disabled || bar?.kind === "transcribing" || bar?.kind === "downloading"}
        focusableWhenDisabled={bar?.kind === "transcribing"}
        onClick={onPress}
        className={listening && "bg-accent-soft! text-primary!"}
      />
    </>
  );
}
