import type { HubMember, HubState } from "@whaleshark/protocol";
import { agoText } from "../sessions";
import type { MachineSummary } from "../machines";
import type { NamedComputer } from "./choice";
import type { JoinProblem } from "./ask";
import type { HubPicture } from "./computers";

/** A computer that a person can choose as the hub, or why not yet. */
export interface Candidate {
  connection: string;
  computer?: string;
  name: string;
  detail: string;
  /** Its server is too old to be the hub. */
  isOld?: true;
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
          ? "Its server is too old"
          : state.state === "connected"
            ? "Looking…"
            : "Not connected",
      ...(isOld && { isOld: true as const }),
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
  /** Its server is too old for this. */
  isOld?: true;
  canRetry: boolean;
  isMember: boolean;
}

/** The names of the computers that joined the hub or could, by their ids. */
export function namesOf(hub: string, known: readonly NamedComputer[], state: HubState | undefined) {
  const names = new Map(
    [...(state?.members ?? []), ...known].map(({ computer, name }) => [computer, name]),
  );
  names.delete(hub);
  for (const { computer } of state?.removed ?? []) names.delete(computer);
  return names;
}

export const byName = (a: NamedComputer, b: NamedComputer) => a.name.localeCompare(b.name);

/** Every known computer that is not the hub itself and was not removed from it, by name. */
export function placesOf(
  hub: string,
  known: readonly NamedComputer[],
  picture: HubPicture,
  now: number,
): Place[] {
  const state = picture.states.get(hub);
  const members = new Map(state?.members?.map((member) => [member.computer, member]));
  return [...namesOf(hub, known, state)]
    .map(([computer, name]) => ({
      computer,
      name,
      isMember: members.has(computer),
      ...standing(computer, state, members.get(computer), picture, now),
    }))
    .sort(byName);
}

/** Whether devices reach a computer through the hub. */
export interface ReachedPlace extends NamedComputer {
  text: string;
  /** Absent where a person can change nothing about it here. */
  isOn?: boolean;
  /** Its server is too old for this. */
  isOld?: true;
}

export function reachedPlaces(
  hub: string,
  known: readonly NamedComputer[],
  picture: HubPicture,
  leftOut: readonly string[],
  now: number,
): ReachedPlace[] {
  return [...namesOf(hub, known, picture.states.get(hub))]
    .map(([computer, name]) => ({
      computer,
      name,
      ...reaching(computer, picture.states.get(hub), picture, leftOut.includes(computer), now),
    }))
    .sort(byName);
}

/** The names of the computers that this app is connected to through the hub now. */
export function throughHub(machines: readonly MachineSummary[], computer?: string): string[] {
  return machines
    .filter(
      ({ serverId, state }) =>
        state.state === "connected" &&
        state.throughHub === true &&
        (computer === undefined || serverId === computer),
    )
    .map(({ name }) => name);
}

/** What ending the way to the computers `names` does, or undefined when nothing uses it. */
export function endsWay(
  names: readonly string[],
  again = "switch it on again",
): string | undefined {
  if (!names.length) return undefined;
  const all =
    names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const ended = names.length === 1 ? "that connection" : "those connections";
  return `You are connected to ${all} through the hub. This ends ${ended}, and you can ${again} only when this app reaches ${all} directly.`;
}

function reaching(
  computer: string,
  hub: HubState | undefined,
  { states, old, withReach }: HubPicture,
  isOut: boolean,
  now: number,
): Pick<ReachedPlace, "text" | "isOn" | "isOld"> {
  const state = states.get(computer);
  const here = state?.reachHere;
  if (old.has(computer) || (state && !withReach.has(computer)))
    return { text: "Its server is too old to be reached through the hub", isOld: true };
  if (isOut) return { text: "Left out", isOn: false };
  if (here?.state === "no-ssh")
    return { text: "It has no SSH server, so it cannot be reached like this" };
  const says = (text: string) => ({ text, isOn: true });
  if (hub?.reach?.computers.includes(computer)) return says("Can be reached through the hub");
  if (!hub?.members) return says("Checking");
  const member = hub.members.find((one) => one.computer === computer);
  if (!member) return says(join);
  if (!state) return says(lastHeard(member, now));
  if (!here?.on || here.state === "new" || here.state === "open") return says("Connecting…");
  return says(here.message ?? "The hub cannot lead to it now");
}

const join = "Not a member · Connect it and the hub to join";
function lastHeard(member: HubMember, now: number, failed = false) {
  if (member.lastAt === null) return "Member · Checking";
  if (!failed && now - member.lastAt < 60_000) return "Member · Reached";
  return `Member · Not reached now · Last heard ${agoText(member.lastAt, now)}`;
}

const waitingText =
  "Waiting for the hub. It takes no new connections for a moment, then this goes on by itself.";

function standing(
  computer: string,
  hub: HubState | undefined,
  member: HubMember | undefined,
  { states, old, joining, waiting, problems }: HubPicture,
  now: number,
): Pick<Place, "text" | "problem" | "canRetry" | "isOld"> {
  const state = states.get(computer);
  const link = state?.hub === hub?.hub ? state?.link : undefined;
  const problem = problems.get(computer);
  const says = (text: string) => ({ text, canRetry: false });
  if (!hub?.members) return says("Checking");
  if (joining.has(computer)) return says("Joining…");
  if (problem) return { text: "Could not join", problem, canRetry: true };
  if (waiting.has(computer) || (link?.state === "new" && link.message !== undefined))
    return says(waitingText);
  if (old.has(computer)) return { ...says("Its server is too old to join"), isOld: true };
  if (link && link.state !== "new" && link.state !== "reached") {
    const { message, command } = link;
    return {
      text: member
        ? member.lastAt === null
          ? "Member · Cannot reach the hub"
          : lastHeard(member, now, true)
        : join,
      canRetry: !!hub,
      ...(message !== undefined && {
        problem: { message, ...(command !== undefined && { command }) },
      }),
    };
  }
  if (!member) return says(join);
  if (
    (link?.state === "reached" && member.key === link.key) ||
    hub.reach?.computers.includes(computer)
  )
    return says("Member · Reached");
  return says(lastHeard(member, now));
}
