import type { DesktopServer } from "../apps/web/src/desktop";
import { createKept } from "../apps/web/src/saved-settings/kept";
import { createSync } from "../apps/web/src/saved-settings/sync";
import { connectDesktop, fastBackoff, until, type Desktop } from "./desktop-support";

export function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
    clear: () => values.clear(),
  };
}

/**
 * A desktop app of the person that connects to the servers behind `socketOf`, with a clock that is
 * off by some milliseconds.
 */
export function desktopApp(socketOf: (computer: string) => string, clockOff = 0) {
  const storage = memoryStorage();
  const kept = createKept(
    () => storage,
    () => Date.now() + clockOff,
  );
  const sync = createSync(kept, () => storage);
  const desktops = new Set<Desktop>();
  return {
    kept,
    sync,
    value: (name: string) => kept.get(name)?.value,
    connect(computer: string, change: (server: DesktopServer) => DesktopServer = (own) => own) {
      const desktop = connectDesktop(socketOf(computer), fastBackoff);
      desktops.add(desktop);
      const leave = sync.follow(computer, change(desktop.server));
      return () => {
        leave();
        desktop.close();
        desktops.delete(desktop);
      };
    },
    inStep: (computer: string) =>
      until(() => sync.inStep(computer).state === "in-step", `settings in step with ${computer}`),
    close() {
      sync.reset();
      for (const desktop of desktops) desktop.close();
      desktops.clear();
    },
  };
}
