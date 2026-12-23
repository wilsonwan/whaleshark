import { useSyncExternalStore } from "react";
import { getOverlays, openSettings, subscribeOverlays } from "../shell/overlays";

interface Place {
  /** The connection whose agents the page shows, or null until one is chosen. */
  machine: string | null;
  /** The agent whose own page is open, or null for the list. */
  agent: string | null;
  /** What takes the focus the step before took away: the agent that was left, or the way back. */
  focus: string | null;
}

/** Stands for the way back from an agent's page in `Place.focus`. No agent has this id. */
export const wayBack = " back";

const start: Place = { machine: null, agent: null, focus: null };
let place = start;
const listeners = new Set<() => void>();

function publish(next: Place) {
  if (next.machine === place.machine && next.agent === place.agent && next.focus === place.focus)
    return;
  place = next;
  for (const listener of listeners) listener();
}

subscribeOverlays(() => {
  const { settings } = getOverlays();
  if (settings === null) publish(start);
  else if (settings !== "agents") publish({ ...place, agent: null, focus: null });
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Where the agents page is. It starts anew each time Settings opens. */
export const useAgentsPlace = () =>
  useSyncExternalStore(
    subscribe,
    () => place,
    () => place,
  );

export function showAgentsOf(machine: string) {
  publish({ machine, agent: null, focus: null });
}

/** Goes from an agent's page back to the list it is in. */
export function leaveAgent() {
  publish({ ...place, agent: null, focus: place.agent });
}

/** Opens Settings on the agent's own page. */
export function openAgentSettings(agent: string, machine: string | undefined) {
  const focus = getOverlays().settings === "agents" ? wayBack : null;
  openSettings("agents");
  publish({ machine: machine ?? place.machine, agent, focus });
}
