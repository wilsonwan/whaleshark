import type { SavedSettingValue } from "@whaleshark/protocol";
import { callable } from "./callable";

const hints = ["hold", "twice", "release"] as const;
/** What the person has to do for the app to quit after they pressed Ctrl+Q. */
export type QuitHint = (typeof hints)[number];

export interface DesktopQuitKey {
  set(choice: SavedSettingValue<"window.quitKey">): void;
  /** Calls the listener with each hint, and with null when it is over. Returns an unsubscribe. */
  onHint(listener: (hint: QuitHint | null) => void): () => void;
}

export function readQuitKey(value: unknown): DesktopQuitKey | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { set, onHint } = value as Record<string, unknown>;
  if (!callable(set) || !callable(onHint)) return undefined;
  return {
    set: (choice) => void set(choice),
    onHint: (listener) => {
      const unsubscribe = onHint((given: unknown) =>
        listener(hints.find((hint) => hint === given) ?? null),
      );
      return () => {
        if (callable(unsubscribe)) unsubscribe();
      };
    },
  };
}
