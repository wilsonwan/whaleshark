import type { SessionSource } from "../sessions/data";
function saveState() {
  let state: "idle" | "saving" | "failed" = "idle";
  const listeners = new Set<() => void>();
  return {
    read: () => state,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: typeof state) {
      state = next;
      for (const listener of listeners) listener();
    },
  };
}
export function machineSave() {
  const saves = new WeakMap<SessionSource, ReturnType<typeof saveState>>();
  return (source: SessionSource) => {
    let save = saves.get(source);
    if (!save) {
      save = saveState();
      saves.set(source, save);
    }
    return save;
  };
}
