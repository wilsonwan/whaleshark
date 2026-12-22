import { Pause, Play, Square, X } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { Select } from "../ui/Select";
import { speeds } from "./choice";
import { usePlayerState, useReadAloud } from "./context";
import { writeSavedSetting } from "../saved-settings/store";

export const speedLabel = (speed: number) => `${speed}×`;
const speedItems = speeds.map((speed) => ({ value: String(speed), label: speedLabel(speed) }));

/** The controls of a reading of this session, above the message box. */
export function PlayerBar({ session }: { session: string }) {
  const tools = useReadAloud();
  const state = usePlayerState();
  if (!tools || !state || state.target?.session !== session) return null;
  const { player } = tools;
  if (state.status === "idle") {
    return state.failure ? (
      <div className="mb-1.5 flex items-center gap-2 px-1">
        <p role="alert" className="min-w-0 flex-1 text-small text-error">
          Could not read aloud. {state.failure}
        </p>
        <IconButton label="Dismiss" icon={<X />} onClick={() => player.stop()} />
      </div>
    ) : null;
  }
  const paused = state.status === "paused";
  const progress = state.units
    ? (state.unit + (state.status === "loading" ? 0 : 0.5)) / state.units
    : 0;
  return (
    <div
      role="group"
      aria-label="Reading aloud"
      className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-line bg-elevated px-1.5 py-1"
    >
      <IconButton
        label={paused ? "Play" : "Pause"}
        icon={paused ? <Play /> : <Pause />}
        onClick={() => (paused ? player.resume() : player.pause())}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1 px-1">
        <div className="flex items-baseline justify-between gap-2 text-meta text-muted">
          <span className="truncate">
            {state.status === "loading" ? "Starting…" : paused ? "Paused" : "Reading aloud"}
          </span>
          <span className="shrink-0 tabular-nums">
            {Math.min(state.unit + 1, state.units)} of {state.units}
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="Progress"
          aria-valuemin={0}
          aria-valuemax={state.units}
          aria-valuenow={state.unit}
          className="h-1 overflow-hidden rounded-full bg-surface-2"
        >
          <div
            className="h-full rounded-full bg-accent motion-safe:transition-[width] motion-safe:duration-300"
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
        </div>
      </div>
      <div className="w-20 shrink-0">
        <Select
          aria-label="Speed"
          items={speedItems}
          value={String(state.speed)}
          onValueChange={(value) => {
            player.setSpeed(Number(value));
            writeSavedSetting("readAloud.speed", Number(value));
          }}
        />
      </div>
      <IconButton
        label="Stop"
        icon={<Square className="fill-current" />}
        onClick={() => player.stop()}
      />
    </div>
  );
}
