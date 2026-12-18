export type FocusTarget = "files" | "commit" | "publish";

const finders = new Map<FocusTarget, () => HTMLElement | null>();
let pending: FocusTarget | null = null;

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

export function focusPendingRequest() {
  if (pending === null) return;
  const element = focusTarget(pending);
  if (!element) return;
  pending = null;
  element.focus();
}

export function registerFocusTarget(target: FocusTarget, find: () => HTMLElement | null) {
  finders.set(target, find);
  return () => {
    if (finders.get(target) === find) finders.delete(target);
  };
}

export function dropFocusRequest() {
  pending = null;
}
