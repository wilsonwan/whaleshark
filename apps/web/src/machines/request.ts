let requested = false;
const listeners = new Set<() => void>();

export function requestAddConnection() {
  requested = true;
  for (const listener of listeners) listener();
}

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
