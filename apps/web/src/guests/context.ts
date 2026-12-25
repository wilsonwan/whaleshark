import { createContext, useContext, useSyncExternalStore } from "react";
import { useHubNow, type HubPicture } from "../hub";
import { openSession, useSourceState, type SessionSource } from "../sessions";
import { openSettings } from "../shell";
import { showGuests } from "./asked";
import type { GuestLinks, GuestPicture } from "./links";
import { linksSetting, spokenName } from "./words";

const Context = createContext<GuestLinks | undefined>(undefined);

export const GuestsProvider = Context.Provider;

const noSubscription = () => {};

export interface GuestsNow {
  links: GuestLinks;
  picture: GuestPicture;
  hubs: HubPicture;
  /** The id of the server of the hub that this app uses, or null. */
  used: string | null;
  /** The name of a computer for the middle of a sentence: what its person or its system calls it. */
  nameOf: (computer: string) => string | undefined;
}

/** What this app knows of guest links, or nothing without connections to computers. */
export function useGuests(): GuestsNow | undefined {
  const links = useContext(Context);
  const picture = useSyncExternalStore<GuestPicture | undefined>(
    (listener) => links?.subscribe(listener) ?? noSubscription,
    () => links?.picture(),
  );
  const hub = useHubNow();
  const machines = useSourceState()?.machines;
  if (!links || !picture || !hub) return undefined;
  const nameOf = (computer: string) => {
    const name = hub.hub.nameOf(computer);
    const machine = picture.computers.get(computer)?.machine;
    return name && spokenName(name, machines?.find(({ id }) => id === machine)?.connection);
  };
  return { links, picture, hubs: hub.picture, used: hub.used, nameOf };
}

/** Opens the session of a guest with everybody who can look in, by the id of its link or loan. */
export function openGuest(source: SessionSource, links: GuestLinks | undefined, id: string) {
  const guest = links
    ?.picture()
    .guests.find(({ link, loan }) => [link?.id, link?.from?.loan, loan?.id].includes(id));
  const row = source.getState()?.sessions.find((one) => one.id === guest?.session);
  if (!row) return openSettings("hub", linksSetting);
  openSession(source, row);
  showGuests(row.id);
}

export const useGuestLinks = () => useContext(Context);

/** Whether somebody watches the session now. */
export function useWatched(session: string): boolean {
  const links = useContext(Context);
  return useSyncExternalStore(
    (listener) => links?.subscribe(listener) ?? noSubscription,
    () => links?.picture().watched.has(session) ?? false,
  );
}
