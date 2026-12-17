/** How long after a layer closes its returned focus still counts as returned, in milliseconds. */
const returnMs = 1000;

let returned: { element: HTMLElement; at: number } | null = null;

/** Notes that a closing layer is giving the focus back to `element`. */
export function noteReturnedFocus(element: HTMLElement) {
  returned = { element, at: performance.now() };
}

/** True once when `element` gets focus given back by a layer that just closed. */
export function takeReturnedFocus(element: EventTarget | null) {
  const hit =
    returned !== null && returned.element === element && performance.now() - returned.at < returnMs;
  if (hit) returned = null;
  return hit;
}
