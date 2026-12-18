import { maxReadAloudSpeed, minReadAloudSpeed } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";

/** The voice is this device's own when `from` is this; otherwise `from` is a connection's id. */
export const deviceVoice = "device";

export const speeds = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export interface ReadAloudChoice {
  /** A connection whose model speaks, or `deviceVoice`. */
  from: string;
  /** A voice of the local model, or null for its first. */
  modelVoice: string | null;
  /** The `voiceURI` of a voice of this device, or null for its default. */
  deviceVoice: string | null;
  speed: number;
  skipCode: boolean;
}

const key = "whaleshark.readAloud";
export const defaultChoice: ReadAloudChoice = {
  from: "local",
  modelVoice: null,
  deviceVoice: null,
  speed: 1,
  skipCode: true,
};

const listeners = new Set<() => void>();
let held: ReadAloudChoice | undefined;
let raw: string | null | undefined;

function parse(text: string | null): ReadAloudChoice {
  try {
    const stored: unknown = JSON.parse(text ?? "{}");
    if (typeof stored !== "object" || stored === null) return defaultChoice;
    const value = stored as Record<string, unknown>;
    const nonEmpty = (field: unknown) => (typeof field === "string" && field ? field : null);
    const speed = Number(value.speed);
    return {
      from: nonEmpty(value.from) ?? defaultChoice.from,
      modelVoice: nonEmpty(value.modelVoice),
      deviceVoice: nonEmpty(value.deviceVoice),
      speed: speed >= minReadAloudSpeed && speed <= maxReadAloudSpeed ? speed : defaultChoice.speed,
      skipCode: typeof value.skipCode === "boolean" ? value.skipCode : defaultChoice.skipCode,
    };
  } catch {
    return defaultChoice;
  }
}

/** The choice this app keeps for reading aloud. */
export function readChoice(): ReadAloudChoice {
  let text: string | null = null;
  try {
    text = localStorage.getItem(key);
  } catch {
    return held ?? defaultChoice;
  }
  if (held === undefined || text !== raw) {
    raw = text;
    held = parse(text);
  }
  return held;
}

export function changeChoice(change: Partial<ReadAloudChoice>): void {
  held = { ...readChoice(), ...change };
  const text = JSON.stringify(held);
  try {
    localStorage.setItem(key, text);
    raw = text;
  } catch {
    return notify();
  }
  notify();
}

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useReadAloudChoice(): ReadAloudChoice {
  return useSyncExternalStore(subscribe, readChoice, readChoice);
}
