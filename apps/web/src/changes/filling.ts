import { startTransition, useEffect, useState } from "react";
import { useSeen } from "../diff";

/** How many files out of view are read and drawn at once. One request holds as many. */
export const filledAtOnce = 16;

const whenIdle = (run: () => void) =>
  typeof requestIdleCallback === "undefined" ? setTimeout(run, 50) : requestIdleCallback(run);

/**
 * The turns of the files that are out of view, from the top, a few at a time. The files in view go
 * first: a turn waits until every file that has started is done.
 */
export class Filling {
  #waiting = new Map<string, () => void>();
  #started = new Set<string>();
  #scheduled = false;

  /** Calls `begin` when it is the file's turn, unless it starts or leaves before. */
  wait(key: string, begin: () => void) {
    this.#waiting.set(key, begin);
    this.#next();
    return () => {
      this.#waiting.delete(key);
      this.done(key);
    };
  }

  start(key: string) {
    this.#started.add(key);
  }

  done(key: string) {
    this.#started.delete(key);
    this.#next();
  }

  #next() {
    if (this.#scheduled || this.#started.size > 0 || this.#waiting.size === 0) return;
    this.#scheduled = true;
    whenIdle(() => {
      this.#scheduled = false;
      if (this.#started.size > 0) return;
      for (const [key, begin] of [...this.#waiting].slice(0, filledAtOnce)) {
        this.#waiting.delete(key);
        this.#started.add(key);
        begin();
      }
    });
  }
}

/** Whether to read and draw a file: once it is near the view, and otherwise when its turn comes. */
export function useDrawn(filling: Filling, key: string) {
  const { element, seen } = useSeen<HTMLElement>();
  const [turn, setTurn] = useState(false);
  const drawn = seen || turn;
  useEffect(
    () => (drawn ? undefined : filling.wait(key, () => startTransition(() => setTurn(true)))),
    [filling, key, drawn],
  );
  return { element, seen, drawn };
}
