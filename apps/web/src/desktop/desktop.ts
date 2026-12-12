import { parseVersion } from "@whaleshark/protocol";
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
  instance?: { kind: "default" } | { kind: "other"; label: string };
  app?: { version: string };
  carriedServer?: { version: string };
  /** Missing in a plain browser, or when the desktop interface lacks a part. */
  window?: DesktopWindow;
  /** Speaks to the chosen machine's server. */
  server?: DesktopServer;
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

function readInstance(value: unknown): Desktop["instance"] {
  const instance = record(value);
  if (instance?.kind === "default") return { kind: "default" };
  if (
    instance?.kind === "other" &&
    typeof instance.label === "string" &&
    /^[A-Za-z0-9._-]{1,40}$/.test(instance.label)
  )
    return { kind: "other", label: instance.label };
}

function readVersion(value: unknown) {
  const version = record(value)?.version;
  if (typeof version === "string" && version.length <= 64 && parseVersion(version))
    return { version };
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
  const instance = part(readInstance, "instance");
  const app = part(readVersion, "app");
  const carriedServer =
    instance?.kind === "default" ? part(readVersion, "carriedServer") : undefined;
  const server = part((value) => readServer(value, !!carriedServer), "server");
  const machines = part(readMachines, "machines");
  return {
    ...(instance ? { instance } : {}),
    ...(app ? { app } : {}),
    ...(carriedServer ? { carriedServer } : {}),
    ...(window ? { window } : {}),
    ...(server ? { server } : {}),
    ...(machines ? { machines } : {}),
  };
}

/** The desktop interface, read once when the app starts. */
export const startupDesktop: Desktop = readDesktop(
  (globalThis as { whaleshark?: unknown }).whaleshark,
);
