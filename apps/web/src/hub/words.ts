import type { HubMember, HubState } from "@whaleshark/protocol";
import type { MachineSummary } from "../machines";
import type { NamedComputer } from "./choice";
import type { HubPicture, JoinProblem } from "./computers";

/** A computer that a person can choose as the hub, or why not yet. */
export interface Candidate {
  connection: string;
  computer?: string;
  name: string;
  detail: string;
  canBe: boolean;
  /** Whether it is a good choice, as far as its server can know. */
  isGood: boolean;
}

/** What to expect of a computer as the hub. */
export function asHub({ closed, stays }: HubState): string {
  if (closed !== undefined) return `Works only for its own notices. ${closed}`;
  if (stays === "on") return "Stays on";
  return stays === "sleeps"
    ? "Likely to sleep or be turned off. Notices then wait until it is on again."
    : "Works while it is on";
}

/** The connections of this app, with those first that stay on. */
export function candidates(machines: readonly MachineSummary[], picture: HubPicture): Candidate[] {
  const all = machines.map(({ id, serverId, name, state }): Candidate => {
    const hub = serverId === undefined ? undefined : picture.states.get(serverId);
    const isOld = serverId !== undefined && picture.old.has(serverId);
    return {
      connection: id,
      ...(serverId !== undefined && { computer: serverId }),
      name,
      detail: hub
        ? asHub(hub)
        : isOld
          ? "Update its server first"
          : state.state === "connected"
            ? "Looking…"
            : "Not connected",
      canBe: !!hub,
      isGood: hub?.closed === undefined && hub?.stays === "on",
    };
  });
  return all.sort((a, b) => Number(b.isGood) - Number(a.isGood));
}

/** How a computer stands with the hub. */
export interface Place extends NamedComputer {
  text: string;
  problem?: JoinProblem;
  canRetry: boolean;
  isMember: boolean;
}

/** Every known computer that is not the hub itself and was not removed from it, by name. */
export function placesOf(
  hub: string,
  known: readonly NamedComputer[],
  picture: HubPicture,
  ago: (time: number) => string,
): Place[] {
  const state = picture.states.get(hub);
  const members = new Map(state?.members?.map((member) => [member.computer, member]));
  const names = new Map(
    [...members.values(), ...known].map(({ computer, name }) => [computer, name]),
  );
  names.delete(hub);
  for (const { computer } of state?.removed ?? []) names.delete(computer);
  return [...names]
    .map(([computer, name]) => ({
      computer,
      name,
      isMember: members.has(computer),
      ...standing(computer, state, members.get(computer), picture, ago),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function standing(
  computer: string,
  hub: HubState | undefined,
  member: HubMember | undefined,
  { states, old, joining, problems }: HubPicture,
  ago: (time: number) => string,
): Pick<Place, "text" | "problem" | "canRetry"> {
  const state = states.get(computer);
  const link = state?.link;
  const problem = problems.get(computer);
  const says = (text: string) => ({ text, canRetry: false });
  if (joining.has(computer)) return says("Joining…");
  if (problem) return { text: "Could not join", problem, canRetry: true };
  if (old.has(computer)) return says("Update its server to join");
  if (link && link.state !== "new" && link.state !== "reached") {
    const { message, command } = link;
    return {
      text: "Cannot reach the hub",
      canRetry: !!hub,
      ...(message !== undefined && {
        problem: { message, ...(command !== undefined && { command }) },
      }),
    };
  }
  if (member && link?.state === "reached") return says("Reaches the hub");
  if (member && !state)
    return says(member.lastAt === null ? "Joined" : `Last heard ${ago(member.lastAt)}`);
  if (!state) return says("Joins when it is connected");
  return says(hub ? "Joining…" : "Joins when the hub is connected");
}
