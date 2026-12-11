/*
  Where focus goes in the Git view when a command asks for it. The view says where each target
  is while it is drawn. A request made before the view is drawn waits for it.
*/

export type FocusTarget = "files" | "commit";

const finders = new Map<FocusTarget, () => HTMLElement | null>();
let pending: FocusTarget | null = null;

/** The element a target stands for now, or null when the view cannot take focus there yet. */
export function focusTarget(target: FocusTarget): HTMLElement | null {
  return finders.get(target)?.() ?? null;
}

/** Puts focus on a target now, or as soon as the view can take it. */
export function requestFocus(target: FocusTarget) {
  const element = focusTarget(target);
  if (element) {
    pending = null;
    element.focus();
  } else {
    pending = target;
  }
}

/** Called by the view after it draws, to take focus where a command asked for it. */
export function settleFocus() {
  if (pending === null) return;
  const element = focusTarget(pending);
  if (!element) return;
  pending = null;
  element.focus();
}

/** Called by the view as it is drawn and removed. */
export function registerFocusTarget(target: FocusTarget, find: () => HTMLElement | null) {
  finders.set(target, find);
  return () => {
    if (finders.get(target) === find) finders.delete(target);
  };
}

/** Forgets a request that was never taken, as the view goes. */
export function dropFocusRequest() {
  pending = null;
}
