import { createContext, useContext, useSyncExternalStore } from "react";
import type { Player, PlayerState } from "./player";
import type { ReadAloudSource } from "./source";

export interface ReadAloudTools {
  player: Player;
  /** By the name `readAloud.from` gives the computer. */
  sourceFor: (computer: string) => ReadAloudSource | undefined;
}

const ReadAloudContext = createContext<ReadAloudTools | null>(null);
export const ReadAloudProvider = ReadAloudContext.Provider;

/** The session whose timeline shows, with its connection, for the buttons that read a reply. */
export const ReadingSession = createContext<{ session: string; machine: string } | null>(null);

export function useReadAloud(): ReadAloudTools | null {
  return useContext(ReadAloudContext);
}

const noPlayer = () => () => {};
const idleState = () => null;

export function usePlayerState(): PlayerState | null {
  const tools = useReadAloud();
  return useSyncExternalStore(
    tools?.player.subscribe ?? noPlayer,
    tools?.player.state ?? idleState,
    tools?.player.state ?? idleState,
  );
}
