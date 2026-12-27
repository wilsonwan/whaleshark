import { createContext, useSyncExternalStore } from "react";
import type { Session } from "../sessions";

/** The person asked for the list, also where only one device can be shown. */
export const wholeList = Symbol("list");
export const sessionDesktop = Symbol("desktop");
type Choice = typeof sessionDesktop | string | typeof wholeList;
type SessionKey = Pick<Session, "machine" | "id">;

/** The session of the conversation around it. */
export const DevicesSession = createContext<SessionKey | undefined>(undefined);

/** What the person chose in each session. */
const chosen = new Map<string, Choice>();
export const resetDeviceChoices = () => chosen.clear();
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

export const useChosenDevice = (session: Session | null) =>
  useSyncExternalStore(subscribe, () => (session ? chosen.get(keyOf(session)) : undefined));

export interface BuildChoice {
  seq?: number | undefined;
  device?: string;
  refusal?: string;
  requested?: string | undefined;
}

const builds = new Map<string, BuildChoice>();

export const resetBuildChoices = () => builds.clear();

const buildKey = (session: SessionKey | undefined, build: string) =>
  JSON.stringify([session?.machine, session?.id, build]);

export function useBuildChoice(session: SessionKey | undefined, build: string) {
  const key = buildKey(session, build);
  return useSyncExternalStore(subscribe, () => builds.get(key));
}

export function chooseBuildDevice(
  session: SessionKey | undefined,
  build: string,
  choice: BuildChoice,
) {
  builds.set(buildKey(session, build), choice);
  for (const listener of listeners) listener();
}
