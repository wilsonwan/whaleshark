export function momentText(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export interface Moment {
  id: number;
  number: number;
  at: number;
}

const share = (at: number, duration: number) => `${(at / Math.max(1, duration)) * 100}%`;

/** The time of a video, with the moments that have a note. */
export function TimeLine({
  time,
  duration,
  moments,
  onSeek,
  onChoose,
}: {
  time: number;
  duration: number;
  moments: readonly Moment[];
  onSeek: (time: number) => void;
  onChoose: (id: number) => void;
}) {
  return (
    <div className="relative h-6 min-w-0 flex-1">
      <span className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-fill-strong">
        <span
          className="block h-full rounded-full bg-accent"
          style={{ width: share(time, duration) }}
        />
      </span>
      <input
        type="range"
        aria-label="Time"
        aria-valuetext={momentText(time)}
        min={0}
        max={duration}
        step={100}
        value={time}
        onChange={(event) => onSeek(event.target.valueAsNumber)}
        className="peer absolute inset-0 w-full cursor-pointer opacity-0"
      />
      <span
        aria-hidden
        className="pointer-events-none absolute top-1/2 size-3 -translate-1/2 rounded-full bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent"
        style={{ left: share(time, duration) }}
      />
      {moments.map(({ id, number, at }) => (
        <button
          key={id}
          type="button"
          aria-label={`Go to note ${number}, at ${momentText(at)}`}
          onClick={() => onChoose(id)}
          className="absolute top-1/2 size-3 -translate-1/2 rounded-full bg-mark"
          style={{ left: share(at, duration) }}
        />
      ))}
    </div>
  );
}
