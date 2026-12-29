import { useSyncExternalStore } from "react";
import type { SessionSource } from "./data";
import type { Session } from "./model";
import { isCoordinatorChat } from "./conversations";
import { isTaken } from "./one-place";
import { placeVisit, subscribeHistory, viewVisit, visitSession } from "./open";

/** The place that the conversation of a session is to go to. */
export interface ShownPlace {
  session: string;
  seq: number;
  answer?: string;
}

interface Wanted {
  place: ShownPlace;
  /** Whether the view that it was wanted in still shows its conversation. */
  isIn: () => boolean;
}

/** The place that each conversation is on its way to. */
const wanted = new Map<string, Wanted>();
const listeners = new Set<() => void>();

function announce() {
  for (const listener of listeners) listener();
}

/** The chat of a project stays while its threads change, unlike every other conversation. */
function want(place: ShownPlace, isChat: boolean) {
  const visitNow = isChat ? viewVisit : placeVisit;
  const visit = visitNow();
  wanted.set(place.session, { place, isIn: () => visitNow() === visit });
  announce();
}

subscribeHistory(() => {
  const gone = [...wanted].filter(([, { isIn }]) => !isIn());
  for (const [session] of gone) wanted.delete(session);
  if (gone.length) announce();
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Opens a session at an item of its conversation, where a window shows that already in the window. */
export function openSessionAt(source: SessionSource, session: Session, seq: number) {
  const { id, mission } = session;
  const isChat = mission !== undefined && mission.part === undefined && session.parent == null;
  const go = () => want({ session: id, seq }, isChat);
  if (isTaken(id)) go();
  else visitSession(source, id, go);
}

export function showAnswer(session: string, seq: number, answer: string) {
  want({ session, seq, answer }, isCoordinatorChat(session));
}

export function useShownPlace(session: string): ShownPlace | null {
  return useSyncExternalStore(subscribe, () => wanted.get(session)?.place ?? null);
}

/** Call it once the conversation is there, or cannot get there. */
export function arrivedAt(place: ShownPlace) {
  if (wanted.get(place.session)?.place !== place) return;
  wanted.delete(place.session);
  announce();
}
