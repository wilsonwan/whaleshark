/*
  A request, from outside the Connections page, to open its connection dialog to add a
  connection. The page takes it as it opens, or at once when it is open.
*/

let requested = false;
const listeners = new Set<() => void>();

export function requestAddConnection() {
  requested = true;
  for (const listener of listeners) listener();
}

/** Returns whether a request was waiting, and clears it. */
export function takeAddRequest(): boolean {
  const was = requested;
  requested = false;
  return was;
}

export function subscribeAddRequest(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
