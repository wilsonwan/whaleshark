import type { GuestAudience } from "@whaleshark/protocol";
import { inSentence } from "../machines";
import type { ConnectionStatus } from "../sessions";
import type { GuestsNow } from "./context";
import type { Guest } from "./links";

export const linksSetting = "Guest links";
export const guide = "docs/guests.md";

/** What the system calls a computer that the app only knows as the one it runs on, else its name. */
export function spokenName(name: string, connection: ConnectionStatus | undefined) {
  const spoken = inSentence(name);
  if (spoken === name || connection?.source !== "server") return spoken;
  return connection.hostName ?? connection.machine ?? spoken;
}

/** Who can open a link, for the place where one is made. */
export const opensFor = (to: GuestAudience, hub: string) =>
  ({
    here: `Opens on ${hub} only`,
    network: "Opens for people in your Tailscale network",
    anyone: "Opens for anyone who has the link",
  })[to];

/** How a guest stands, before when the link ends. */
export function standing({ watching, openedAt, loan }: Guest, ago: (time: number) => string) {
  if (watching) return "Watching now";
  if (loan) return "The hub is not connected to this app";
  return openedAt === null ? "Not opened yet" : `Opened ${ago(openedAt)}`;
}

/** What stands in the way of a link, with the one thing that helps. */
export interface Obstacle {
  text: string;
  help: "choose hub" | "connect" | "switch on" | "go on" | "see hub";
}

const isHub = ({ used }: GuestsNow, computer: string) => used === null || used === computer;

/** Whether a link to a session of this computer can be offered, or something can be done for it. */
export function canShare(now: GuestsNow, computer: string | undefined): boolean {
  const { picture, used } = now;
  const own = computer === undefined ? undefined : picture.computers.get(computer);
  if (computer === undefined || !own) return false;
  if (isHub(now, computer)) return true;
  if (!own.lends || picture.old.has(used!)) return false;
  return picture.computers.get(used!)?.lends ?? true;
}

export function obstacleOf(now: GuestsNow, computer: string): Obstacle | undefined {
  const { picture, hubs, used } = now;
  if (used === null)
    return {
      text: "Guest links come from your hub, one of your computers that is always on. You have not chosen one yet.",
      help: "choose hub",
    };
  const name = now.nameOf(used) ?? "Your hub";
  const found = picture.computers.get(used);
  if (!found)
    return {
      text: `${name} is your hub and makes the links, but this app is not connected to it now.`,
      help: "connect",
    };
  const { state } = found;
  if (!state) return undefined;
  if (state.closed !== undefined) return { text: state.closed, help: "see hub" };
  if (!state.on) return { text: "Guest links are switched off.", help: "switch on" };
  const { outside } = state;
  if (outside && outside.to !== "here" && (outside.is === "step" || outside.is === "stopped"))
    return {
      text: outside.text ?? "The way in from outside waits for you.",
      help: "go on",
    };
  if (!isHub(now, computer) && hubs.states.get(computer)?.link?.state !== "reached")
    return {
      text: `${now.nameOf(computer) ?? "The computer of this session"} does not reach your hub yet, so ${name} cannot show its sessions.`,
      help: "see hub",
    };
  return undefined;
}
