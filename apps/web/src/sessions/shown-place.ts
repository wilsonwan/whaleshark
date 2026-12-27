import { useSyncExternalStore } from "react";
import { subscribeHistory, viewVisit } from "../history/history";
import type { SessionSource } from "./data";
import type { Session } from "./model";
import { openSession } from "./open";

/** The place that the conversation of a session is to go to. */
export interface ShownPlace {
  session: string;
  seq: number;
  answer?: string;
}

let wanted: ShownPlace | null = null;
let visit = viewVisit();
const listeners = new Set<() => void>();

function set(next: ShownPlace | null) {
  visit = viewVisit();
  wanted = next;
  for (const listener of listeners) listener();
}

subscribeHistory(() => {
  if (wanted && visit !== viewVisit()) set(null);
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Opens a session at an item of its conversation. */
export function openSessionAt(source: SessionSource, session: Session, seq: number) {
  openSession(source, session, () => set({ session: session.id, seq }));
}

export function showAnswer(session: string, seq: number, answer: string) {
  set({ session, seq, answer });
}

export function useShownPlace(session: string): ShownPlace | null {
  const place = useSyncExternalStore(subscribe, () => wanted);
  return place?.session === session ? place : null;
}

/** Call it once the conversation is there, or cannot get there. */
export function arrivedAt(place: ShownPlace) {
  if (wanted === place) set(null);
}
