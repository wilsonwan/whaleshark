import { useEffect, useState } from "react";
import { callable } from "./callable";
import { readBackground, type DesktopBackground } from "./linux-background";
import { readPhones, type DesktopPhones } from "./linux-phones";

/** Putting Linux on this Windows computer, while that goes on or after it failed. */
export type LinuxSetup =
  | { step: "check" | "permission" | "linux" | "restart" }
  | { step: "download"; received: number; total: number }
  | { step: "failed"; message: string };

/** The Linux systems of this Windows computer. The server of this computer runs in the chosen one. */
export interface LinuxState {
  systems: { id: string; name: string }[];
  chosen: string | null;
  setup?: LinuxSetup;
}

export type LinuxFolder = { path: string } | { message: string };
export type LinuxReply = { ok: true } | { ok: false; message: string };

export interface DesktopLinux {
  state(): Promise<LinuxState>;
  onChange(listener: (state: LinuxState) => void): () => void;
  choose(id: string): void;
  /** Asks for a Windows folder, and gives the path it has in Linux. Undefined when cancelled. */
  folder(): Promise<LinuxFolder | undefined>;
  /** Restarts that Linux system. */
  enableSystemd(id: string): Promise<LinuxReply>;
  /** Puts Linux on this computer. Windows then asks for permission. */
  setUp(): void;
  /** Whether Windows restarts. */
  restartWindows(): Promise<boolean>;
  phones?: DesktopPhones;
  background?: DesktopBackground;
}

const none: LinuxState = { systems: [], chosen: null };
const unreadable = "Whaleshark could not read the answer.";

const record = (value: unknown) =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
const text = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 4096;

function readSetup(value: unknown): LinuxSetup | undefined {
  const { step, received, total, message } = record(value) ?? {};
  switch (step) {
    case "check":
    case "permission":
    case "linux":
    case "restart":
      return { step };
    case "download":
      return typeof received === "number" && typeof total === "number"
        ? { step, received, total }
        : undefined;
    case "failed":
      return { step, message: text(message) ? message : unreadable };
  }
}

function readState(value: unknown): LinuxState {
  const { systems, chosen, setup } = record(value) ?? {};
  if (!Array.isArray(systems)) return none;
  const read = systems.flatMap((item: unknown) => {
    const { id, name } = record(item) ?? {};
    return text(id) && text(name) ? [{ id, name }] : [];
  });
  const going = readSetup(setup);
  return {
    systems: read,
    chosen: read.find(({ id }) => id === chosen)?.id ?? null,
    ...(going && { setup: going }),
  };
}

function readFolder(value: unknown): LinuxFolder | undefined {
  if (value === undefined) return;
  const { path, message } = record(value) ?? {};
  if (text(path) && path.startsWith("/")) return { path };
  return { message: text(message) ? message : unreadable };
}

export function readLinux(value: unknown): DesktopLinux | undefined {
  const source = record(value);
  if (!source) return;
  const { state, onChange, choose, folder, enableSystemd, setUp, restartWindows } = source;
  if (
    !callable(state) ||
    !callable(onChange) ||
    !callable(choose) ||
    !callable(folder) ||
    !callable(enableSystemd) ||
    !callable(setUp) ||
    !callable(restartWindows)
  )
    return;
  const answer = (ask: () => unknown) =>
    Promise.resolve()
      .then(ask)
      .catch(() => null);
  const phones = readPhones(source.phones);
  const background = readBackground(source.background);
  return {
    ...(phones && { phones }),
    ...(background && { background }),
    state: async () => readState(await answer(() => state())),
    onChange: (listener) => {
      const off: unknown = onChange((next: unknown) => listener(readState(next)));
      return () => {
        if (callable(off)) off();
      };
    },
    choose: (id) => void choose(id),
    folder: async () => readFolder(await answer(() => folder())),
    enableSystemd: async (id) => {
      const { ok, message } = record(await answer(() => enableSystemd(id))) ?? {};
      return ok === true ? { ok } : { ok: false, message: text(message) ? message : unreadable };
    },
    setUp: () => void setUp(),
    restartWindows: async () => (await answer(() => restartWindows())) === true,
  };
}

export function useLinux(linux: DesktopLinux | undefined): LinuxState {
  const [state, setState] = useState(none);
  useEffect(() => {
    if (!linux) return;
    let told = false;
    let active = true;
    const off = linux.onChange((next) => {
      told = true;
      setState(next);
    });
    void linux.state().then((first) => {
      if (active && !told) setState(first);
    });
    return () => {
      active = false;
      off();
    };
  }, [linux]);
  return state;
}
