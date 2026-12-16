import { useSyncExternalStore } from "react";
import type { ReadLength } from "./answer";

export interface ConversationSettings {
  /** How long a pause ends a message, in milliseconds. */
  pauseMs: number;
  read: ReadLength;
}

export const pauses = [600, 900, 1200, 1800] as const;
export const defaultSettings: ConversationSettings = { pauseMs: 900, read: "full" };

const key = "whaleshark.conversation";
const listeners = new Set<() => void>();
let raw: string | null | undefined;
let held: ConversationSettings = defaultSettings;

function parse(text: string | null): ConversationSettings {
  try {
    const value: unknown = JSON.parse(text ?? "{}");
    if (typeof value !== "object" || value === null) return defaultSettings;
    const { pauseMs, read } = value as Record<string, unknown>;
    return {
      pauseMs: pauses.find((pause) => pause === pauseMs) ?? defaultSettings.pauseMs,
      read: read === "first" || read === "full" ? read : defaultSettings.read,
    };
  } catch {
    return defaultSettings;
  }
}

export function readConversationSettings(): ConversationSettings {
  let text: string | null;
  try {
    text = localStorage.getItem(key);
  } catch {
    return held;
  }
  if (text !== raw) {
    raw = text;
    held = parse(text);
  }
  return held;
}

export function changeConversationSettings(change: Partial<ConversationSettings>): void {
  held = { ...readConversationSettings(), ...change };
  const text = JSON.stringify(held);
  try {
    localStorage.setItem(key, text);
    raw = text;
  } catch {
    raw = undefined;
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useConversationSettings(): ConversationSettings {
  return useSyncExternalStore(subscribe, readConversationSettings, readConversationSettings);
}
