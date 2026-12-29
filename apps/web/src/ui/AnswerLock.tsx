import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./Button";

/** Why nothing here can be answered for now, and the one thing that changes it. */
export interface AnswerLock {
  words: string;
  action: string;
  /** Whether the action cannot be used either. */
  isOff: boolean;
  /** Gives what went wrong, or nothing. */
  run: () => Promise<string>;
}

/** Turns off every control under it that answers something. What was typed or marked stays. */
export const AnswerLockContext = createContext<AnswerLock | null>(null);

export const useAnswerLock = () => useContext(AnswerLockContext);

/** Runs the action of a lock, one at a time. */
export function useUnlock(lock: AnswerLock | null, onDone?: () => void) {
  const [state, setState] = useState({ isBusy: false, failure: "" });
  async function unlock() {
    if (!lock || state.isBusy) return;
    setState({ isBusy: true, failure: "" });
    const failure = await lock.run();
    setState({ isBusy: false, failure });
    if (!failure) onDone?.();
  }
  return { ...state, isOff: state.isBusy || !!lock?.isOff, unlock: () => void unlock() };
}

/** Stands on a card that cannot be answered. The card gets the focus when it can be again. */
export function LockedLine() {
  const lock = useAnswerLock();
  return lock && <Line lock={lock} />;
}

function Line({ lock }: { lock: AnswerLock }) {
  const { failure, isOff, unlock } = useUnlock(lock);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const line = root.current!;
    const card = line.closest<HTMLElement>('[tabindex="-1"]');
    return () => {
      if (line.contains(document.activeElement)) card?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div ref={root} className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-muted">
        <span className="min-w-0">{lock.words}</span>
        <Button size="small" disabled={isOff} focusableWhenDisabled onClick={unlock}>
          {lock.action}
        </Button>
      </div>
      <p role="alert" className="text-small text-error wrap-anywhere empty:hidden">
        {failure}
      </p>
    </div>
  );
}
