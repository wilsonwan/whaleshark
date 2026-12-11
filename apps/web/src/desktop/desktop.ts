import { readMachines, type DesktopMachines } from "../machines/interface";
import { readServer, type DesktopServer } from "./server";

/*
  The one place the web app reads the desktop interface. The desktop preload exposes it on
  window as `whaleshark`. In a plain browser it is missing, and so is any part the web app
  cannot use: every part is checked here, once, at start.
*/

/** The desktop window's own controls. */
export interface DesktopWindow {
  minimise(): void;
  /** Maximises the window, or restores it when it is maximised. */
  toggleMaximise(): void;
  close(): void;
  isMaximised(): Promise<boolean>;
  /** Calls the listener whenever the window is maximised or restored. Returns an unsubscribe. */
  onMaximisedChange(listener: (maximised: boolean) => void): () => void;
}

export interface Desktop {
  /** Missing in a plain browser, or when the desktop interface lacks a part. */
  window?: DesktopWindow;
  /** The connection to the chosen machine's server, through the main process. */
  server?: DesktopServer;
  /** The machines the app is linked to, and the choice of the one `server` speaks to. */
  machines?: DesktopMachines;
}

const windowMethods = [
  "minimise",
  "toggleMaximise",
  "close",
  "isMaximised",
  "onMaximisedChange",
] as const;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function readWindow(value: unknown): DesktopWindow | undefined {
  const source = record(value);
  if (!source) return undefined;
  const methods: Record<string, unknown> = {};
  for (const name of windowMethods) {
    const method = source[name];
    if (typeof method !== "function") return undefined;
    methods[name] = method;
  }
  const raw = methods as unknown as DesktopWindow;
  return {
    minimise: () => raw.minimise(),
    toggleMaximise: () => raw.toggleMaximise(),
    close: () => raw.close(),
    isMaximised: async () => (await raw.isMaximised()) === true,
    onMaximisedChange: (listener) => {
      const unsubscribe: unknown = raw.onMaximisedChange((maximised) =>
        listener(maximised === true),
      );
      return () => {
        if (typeof unsubscribe === "function") unsubscribe();
      };
    },
  };
}

/** Reads the object the preload exposes. Anything missing or malformed is left out. */
export function readDesktop(source: unknown): Desktop {
  const desktop = record(source);
  const part = <T>(read: (value: unknown) => T | undefined, name: string): T | undefined => {
    try {
      return read(desktop?.[name]);
    } catch {
      return undefined;
    }
  };
  const window = part(readWindow, "window");
  const server = part(readServer, "server");
  const machines = part(readMachines, "machines");
  return {
    ...(window ? { window } : {}),
    ...(server ? { server } : {}),
    ...(machines ? { machines } : {}),
  };
}

/** The desktop interface, read once when the app starts. */
export const startupDesktop: Desktop = readDesktop(
  (globalThis as { whaleshark?: unknown }).whaleshark,
);
