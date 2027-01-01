import { createContext, useContext, useSyncExternalStore } from "react";
import type { Player, PlayerState } from "./player";
import type { ReadAloudSource } from "./source";

export interface ReadAloudTools {
  player: Player;
  /** By the id of a connection, or of its computer. */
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

export function useReading(session: string | undefined, item: string) {
  const player = useReadAloud()?.player;
  const reading = () => {
    const state = player?.state();
    return (
      !!state?.target &&
      state.status !== "idle" &&
      state.target.session === session &&
      state.target.item === item
    );
  };
  return useSyncExternalStore(player?.subscribe ?? noPlayer, reading, reading);
}
