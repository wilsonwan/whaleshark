/** How many frames the focus waits for something to be drawn, and for what holds it to be open. */
const frames = 90;

/**
 * Moves the focus to what `find` gives, now or once that can take it, and calls `done`. While
 * `find` gives undefined it looks again. `isMeant` says whether the focus is still to move.
 * With `focusVisible` the focus shows also when the person used the mouse last.
 */
export function focusOnceShown(
  find: (isLast: boolean) => HTMLElement | undefined,
  isMeant: () => boolean,
  done?: (target: HTMLElement | undefined) => void,
  options?: Pick<FocusOptions, "focusVisible">,
): () => void {
  let left = frames;
  let frame = 0;
  const attempt = () => {
    if (!isMeant()) return done?.(undefined);
    const target = find(left === 0);
    target?.focus(options);
    if (target && document.activeElement === target) return done?.(target);
    if (left-- > 0) frame = requestAnimationFrame(attempt);
    else done?.(undefined);
  };
  attempt();
  return () => cancelAnimationFrame(frame);
}
