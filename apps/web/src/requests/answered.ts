let place: string | null = null;
const listeners = new Set<() => void>();

function set(next: string | null) {
  if (place === next) return;
  place = next;
  for (const listener of listeners) listener();
}

/** The place of the session where the person answered last, until they move on from it. */
export const answeredAt = {
  read: () => place,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  note: (at: string) => set(at),
  forget(at: string) {
    if (place === at) set(null);
  },
};
