let place: string | null = null;
let open: string | null = null;
const listeners = new Set<() => void>();

function set(next: string | null) {
  if (place === next) return;
  place = next;
  for (const listener of listeners) listener();
}

/** The place of the open session once the person answered there, until they move on from it. */
export const answeredAt = {
  read: () => place,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** Counts `at` as the open session until the returned function is called. */
  enter(at: string) {
    open = at;
    return () => {
      if (open === at) open = null;
      answeredAt.forget(at);
    };
  },
  /** Does nothing when the person has left `at` since. */
  note(at: string) {
    if (open === at) set(at);
  },
  forget(at: string) {
    if (place === at) set(null);
  },
};
