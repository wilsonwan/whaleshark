import { useEffect, useRef } from "react";
import { cx } from "./classes";
import { usePageVisible } from "./usePageVisible";

/** How long each level lasts, in milliseconds. */
export const levelMs = 100;

export interface Sound {
  /** The loudness of stretches of `levelMs` in the order they were heard, from 0 to 1. */
  levels: readonly number[];
  /** Whether it is pure digital silence, as a muted microphone gives. */
  silent: boolean;
}

export interface SoundFeed {
  /** Calls the listener for each piece of sound until the stop it returns is called. */
  subscribe: (listener: (sound: Sound) => void) => () => void;
}

const shownBars = 9;
const levelsPerSlide = 2;
const barIndexes = Array.from({ length: shownBars + levelsPerSlide }, (_, index) => index);
const stillShape = [0.5, 0.75, 0.6, 0.9, 1, 0.9, 0.6, 0.75, 0.5];

const reducedMotion = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** Draws what comes from the feed without rendering again. Returns a stop. */
function draw(track: HTMLElement, feed: SoundFeed) {
  const bars = Array.from(track.children) as HTMLElement[];
  let heights = bars.map(() => 0);
  const show = () => {
    for (const [index, bar] of bars.entries()) bar.style.height = `${heights[index]! * 100}%`;
  };
  const stop = feed.subscribe(({ levels }) => {
    const news = levels.slice(-levelsPerSlide);
    if (!news.length) return;
    if (reducedMotion()) {
      const loudest = Math.max(...news);
      heights = [...news.map(() => 0), ...stillShape.map((part) => part * loudest)].slice(
        -bars.length,
      );
      return show();
    }
    heights = [...heights.slice(news.length), ...news];
    show();
    track.animate?.(
      [
        { transform: `translateX(${(news.length * 100) / bars.length}%)` },
        { transform: "translateX(0)" },
      ],
      { duration: news.length * levelMs },
    );
  });
  return () => {
    stop();
    heights = heights.map(() => 0);
    show();
  };
}

/**
  How loud the sound is, as bars that move from right to left. It draws nothing while the window
  is hidden, and the bars sink when it is `settled`. In a narrow row it shows fewer bars.
*/
export function SoundBars({ feed, settled = false }: { feed: SoundFeed; settled?: boolean }) {
  const track = useRef<HTMLSpanElement>(null);
  const visible = usePageVisible();
  useEffect(() => {
    if (settled || !visible || !track.current) return;
    return draw(track.current, feed);
  }, [feed, settled, visible]);
  return (
    <span
      aria-hidden
      data-sound-bars
      className="@container relative block h-4 w-11.25 min-w-3.75 shrink-999"
    >
      <span className="absolute inset-y-0 right-0 w-full max-w-[round(down,100cqw,calc(var(--spacing)*1.25))] overflow-hidden">
        <span ref={track} className="absolute inset-y-0 right-0 flex items-center">
          {barIndexes.map((index) => (
            <span
              key={index}
              className={cx(
                "ml-0.5 min-h-0.75 w-0.75 shrink-0 rounded-full bg-accent forced-color-adjust-none",
                settled && "transition-[height]",
              )}
            />
          ))}
        </span>
      </span>
    </span>
  );
}
