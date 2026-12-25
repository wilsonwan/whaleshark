import { createContext, useSyncExternalStore } from "react";
import type { Session } from "../sessions";

/** The person asked for the list, also where only one device can be shown. */
export const wholeList = Symbol("list");
type Choice = string | typeof wholeList;
type SessionKey = Pick<Session, "machine" | "id">;

/** The session of the conversation around it. */
export const DevicesSession = createContext<SessionKey | undefined>(undefined);

/** What the person chose in each session. */
const chosen = new Map<string, Choice>();
const listeners = new Set<() => void>();

const keyOf = ({ machine, id }: SessionKey) => `${machine}:${id}`;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Shows a device, or the whole list, wherever the devices of the session are shown. */
export function chooseDevice(session: SessionKey, choice: Choice): void {
  chosen.set(keyOf(session), choice);
  for (const listener of listeners) listener();
}

export const useChosenDevice = (session: Session) =>
  useSyncExternalStore(subscribe, () => chosen.get(keyOf(session)));
