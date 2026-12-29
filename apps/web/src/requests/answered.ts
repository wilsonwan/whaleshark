const open = new Set<string>();
const answered = new Set<string>();
const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

/** The places of the open sessions where the person answered, until they move on from them. */
export const answeredAt = {
  has: (at: string) => answered.has(at),
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** Counts `at` as an open session until the returned function is called. */
  enter(at: string) {
    open.add(at);
    return () => {
      open.delete(at);
      answeredAt.forget(at);
    };
  },
  /** Does nothing when the person has left `at` since. */
  note(at: string) {
    if (!open.has(at) || answered.has(at)) return;
    answered.add(at);
    changed();
  },
  forget(at: string) {
    if (answered.delete(at)) changed();
  },
};
