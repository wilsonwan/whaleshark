/** How long after a layer closes its returned focus still counts as returned, in milliseconds. */
const returnMs = 1000;

let returned: { element: HTMLElement; at: number } | null = null;

/** Notes that a closing layer is giving the focus back to `element`. */
export function noteReturnedFocus(element: HTMLElement | null) {
  if (element) returned = { element, at: performance.now() };
}

type FocusChoice = boolean | void | HTMLElement | null;

/** The same choice of where focus goes when a layer closes, noted as returned focus. */
export function noted<Choice extends FocusChoice>(choose: () => Choice) {
  return () => {
    const target = choose();
    if (target instanceof HTMLElement) noteReturnedFocus(target);
    return target;
  };
}

/** True once when `element` gets focus given back by a layer that just closed. */
export function takeReturnedFocus(element: EventTarget | null) {
  const hit =
    returned !== null && returned.element === element && performance.now() - returned.at < returnMs;
  if (hit) returned = null;
  return hit;
}
