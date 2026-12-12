import {
  maxDictationEndMessageLength,
  type CloudProvider,
  type DictationModel,
} from "@whaleshark/protocol";
import type { MachineDictation, UnavailableReason } from "./source";

export const providerNames: Record<CloudProvider, string> = {
  openai: "OpenAI",
  xai: "xAI",
  groq: "Groq",
  openrouter: "OpenRouter",
  custom: "Custom",
};

export function dictationMessage(text: string): string {
  const message = Array.from(text.replace(/\p{Cc}/gu, ""))
    .slice(0, maxDictationEndMessageLength)
    .join("");
  return message.trim() ? message : "Dictation failed.";
}

/** Sizes in decimal units: MB below 1 GB, and GB to two places from 1 GB up. */
export function formatSize(bytes: number): string {
  return bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(2)} GB`;
}

/** The whole percent received, from 0 to 100. */
export function downloadPercent(received: number, total: number): number {
  return total > 0 ? Math.min(100, Math.floor((received * 100) / total)) : 0;
}

export const unavailableLines: Record<UnavailableReason, string> = {
  "not-connected": "Not connected to the machine",
  "no-dictation": "This server has no dictation. Update it to use dictation.",
  subscribing: "Reading dictation from the machine",
  unreadable: "The machine's dictation could not be read. The app asks again shortly.",
};

export interface DeviceLine {
  text: string;
  error: boolean;
  canRetryGpu: boolean;
}

export function deviceLine({ engine, gpu, using }: MachineDictation): DeviceLine {
  if (engine.state === "failed") return { text: engine.message, error: true, canRetryGpu: false };
  if (gpu.state === "failed") {
    return {
      text: `The GPU failed and the CPU is used instead: ${gpu.message}`,
      error: false,
      canRetryGpu: true,
    };
  }
  if (gpu.state === "none") {
    return { text: "No GPU found. The CPU is used.", error: false, canRetryGpu: false };
  }
  if (engine.state !== "stopped" && using !== null) {
    const text = using === "gpu" ? "Using the GPU" : "Using the CPU";
    return { text, error: false, canRetryGpu: false };
  }
  return { text: "Starts when you dictate.", error: false, canRetryGpu: false };
}

export const shortcutModes = ["auto", "toggle", "hold"] as const;
export type ShortcutMode = (typeof shortcutModes)[number];

export const shortcutModeLabels: Record<ShortcutMode, string> = {
  auto: "Auto",
  toggle: "Toggle",
  hold: "Hold",
};

export const shortcutModeLines: Record<ShortcutMode, string> = {
  auto: "Tap to start and tap again to stop. Hold to talk, and let go to stop.",
  toggle: "Press to start and press again to stop.",
  hold: "Hold to talk, and let go to stop.",
};

export const dictationShortcut = "Ctrl+Shift+D";

/** The downloads that started, finished or failed between two states. Progress is left out. */
export function downloadNews(
  before: readonly DictationModel[],
  after: readonly DictationModel[],
): string[] {
  const was = new Map(before.map((model) => [model.id, model.download.state]));
  const news: string[] = [];
  for (const { id, name, download } of after) {
    const previous = was.get(id);
    if (previous === undefined || previous === download.state) continue;
    if (download.state === "downloading") news.push(`Downloading ${name}`);
    else if (download.state === "ready" && previous === "downloading") {
      news.push(`${name} is downloaded`);
    } else if (download.state === "failed") {
      news.push(`The download of ${name} failed: ${download.message}`);
    }
  }
  return news;
}
