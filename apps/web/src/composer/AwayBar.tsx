import { Mic } from "lucide-react";
import { useEffect, useState } from "react";
import { ongoingSound, useUnheard } from "../dictation";
import { newSessionTitle, TitleText } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { SoundBars } from "../ui/SoundBars";
import { Revealed } from "../ui/Revealed";
import { useAway, type Away } from "./ongoing";

const phases = {
  listening: "Listening",
  recording: "Recording",
  replaying: "Turning the recording into text",
  writing: "Writing the last words",
  sending: "Sending the recording",
} as const;

function CopyRescued({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => setState("idle"), [text]);
  return (
    <Button
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => setState("copied"),
          () => setState("failed"),
        )
      }
    >
      {state === "copied" ? "Copied" : state === "failed" ? "Could not copy" : "Copy text"}
    </Button>
  );
}

const listens = ({ phase }: Away) =>
  phase === "listening" || phase === "recording" || phase === "replaying";

/** Says what a dictation does while the box it writes to is not on the screen. */
export function AwayBar({
  className,
  drags = false,
}: {
  className?: string;
  /** Whether the desktop window can be dragged by it. */
  drags?: boolean;
}) {
  const away = useAway();
  const hears = away?.phase === "listening" || away?.phase === "recording";
  const unheard = useUnheard(ongoingSound, hears);
  if (!away) return null;
  const said = away.phase === "message" ? away.message : phases[away.phase];
  return (
    <section
      aria-label="Dictation in another place"
      data-drag-region={drags ? "" : undefined}
      className={cx("flex min-h-10 shrink-0 items-center gap-2.5 px-3 py-1 text-small", className)}
    >
      <Mic
        aria-hidden
        className={cx(
          "size-4 shrink-0 stroke-[1.75]",
          listens(away) ? "text-accent" : "text-muted",
        )}
      />
      <span role="status" className="flex min-w-0 shrink items-center gap-2.5">
        <span
          className={
            away.phase === "message" ? "min-w-0 wrap-anywhere text-error" : "shrink-0 font-medium"
          }
        >
          <Revealed text={said ?? ""} />
        </span>
        {hears && <SoundBars feed={ongoingSound} />}
        {unheard && <span className="min-w-0 truncate text-muted">{unheard}</span>}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted">
        {away.title === undefined ? newSessionTitle : <TitleText title={away.title} />}
      </span>
      {away.rescued && <CopyRescued text={away.rescued} />}
      {away.back && <Button onClick={away.back}>Go back</Button>}
      {listens(away) && <Button onClick={away.stop}>Stop</Button>}
      {away.phase === "message" && <Button onClick={away.dismiss}>Dismiss</Button>}
    </section>
  );
}
