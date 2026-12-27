import { useEffect, useRef, useState } from "react";
import { lengthText } from "../dictation/wav";
import { useSource } from "../sessions";
import { PlaybackButton } from "../ui/PlaybackButton";
import type { Chip } from "./drafts";

const unreadable = "The recording could not be played.";

/** The length of a recording, from the clip made here or from what the server said. */
export function chipLength(chip: Chip): number | undefined {
  if (chip.clip) return chip.clip.durationMs;
  return chip.state === "ready" ? chip.file.durationMs : undefined;
}

export function Levels({ levels }: { levels: readonly number[] }) {
  const top = Math.max(0.05, ...levels);
  return (
    <svg
      aria-hidden
      data-levels
      viewBox={`0 0 ${levels.length * 3} 16`}
      className="h-4 shrink-0 text-muted"
      style={{ width: `${levels.length * 3}px` }}
    >
      {levels.map((level, index) => {
        const height = Math.max(2, (level / top) * 16);
        return (
          <rect
            key={index}
            x={index * 3}
            y={(16 - height) / 2}
            width={2}
            height={height}
            rx={1}
            fill="currentColor"
          />
        );
      })}
    </svg>
  );
}

export function PlayButton({ chip, onFailure }: { chip: Chip; onFailure: (text: string) => void }) {
  const source = useSource();
  const [playing, setPlaying] = useState(false);
  const player = useRef<{ audio: HTMLAudioElement; url: string }>(undefined);
  const loading = useRef<Promise<Uint8Array | undefined>>(undefined);
  useEffect(
    () => () => {
      loading.current = undefined;
      player.current?.audio.pause();
      if (player.current) URL.revokeObjectURL(player.current.url);
    },
    [],
  );
  async function load() {
    if (chip.clip) return chip.clip.wav;
    if (chip.state !== "ready") return undefined;
    const outcome = await source.readRecording(chip.file.id);
    return outcome.ok ? outcome.value : undefined;
  }
  async function toggle() {
    if (playing) {
      player.current?.audio.pause();
      setPlaying(false);
      return;
    }
    if (!player.current) {
      if (loading.current) return;
      const pending = load();
      loading.current = pending;
      const bytes = await pending;
      if (loading.current !== pending) return;
      loading.current = undefined;
      if (!bytes) return onFailure(unreadable);
      const url = URL.createObjectURL(new Blob([bytes.slice()], { type: "audio/wav" }));
      const audio = new Audio(url);
      audio.onended = () => setPlaying(false);
      player.current = { audio, url };
    }
    const { audio } = player.current;
    setPlaying(true);
    try {
      await audio.play();
    } catch {
      setPlaying(false);
      onFailure(unreadable);
    }
  }
  const length = chipLength(chip);
  const name = `the recording${length === undefined ? "" : `, ${lengthText(length)}`}`;
  return (
    <PlaybackButton
      label={name}
      playing={playing}
      disabled={chip.state === "failed" && !chip.clip}
      onClick={() => void toggle()}
    />
  );
}
