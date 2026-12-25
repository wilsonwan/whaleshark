import type { ComputerLinks } from "@whaleshark/protocol";
import type { JoinProblem } from "./ask";
import type { NamedComputer } from "./choice";
import type { HubPicture } from "./computers";
import { switchKey, type LinkedPicture, type LinkPair } from "./linked-computers";
import { linkSwitches, type LinkSwitch } from "./linked-notes";
import { byName, namesOf } from "./words";

export interface LinkSwitchPlace {
  isOn: boolean;
  canChange: boolean;
}

export interface LinkedProblem extends JoinProblem {
  /** What can be tried again once the person did something about it. */
  pairs: LinkPair[];
}

/** How a computer stands with the work for the others. */
export interface LinkedPlace extends NamedComputer {
  text?: string;
  /** Its server is too old for this. */
  isOld?: true;
  /** Absent where a person can change nothing about it. */
  switches?: Record<LinkSwitch, LinkSwitchPlace>;
  /** What it keeps beside the switches. Absent while that cannot be changed. */
  settings?: Pick<Required<ComputerLinks>, "shares" | "turn" | "atOnce"> & {
    most: ComputerLinks["most"];
  };
  /** What is on there and was not confirmed in this app. */
  unconfirmed: LinkSwitch[];
  lines: string[];
  problems: LinkedProblem[];
}

/** The hub, and every known computer that was not removed from it, by name. */
export function linkedPlaces(
  hub: string,
  hubName: string,
  known: readonly NamedComputer[],
  picture: HubPicture,
  linked: LinkedPicture,
): LinkedPlace[] {
  const names = namesOf(hub, known, picture.states.get(hub));
  const others = [...names].map(([computer, name]) => ({ computer, name })).sort(byName);
  names.set(hub, hubName);
  return [{ computer: hub, name: hubName }, ...others].map((one) => ({
    ...one,
    ...standing(one.computer, hub, names, picture, linked),
  }));
}

function standing(
  computer: string,
  hub: string,
  names: ReadonlyMap<string, string>,
  picture: HubPicture,
  linked: LinkedPicture,
): Omit<LinkedPlace, keyof NamedComputer> {
  const nothing = { unconfirmed: [], lines: [], problems: [] };
  if (linked.old.has(computer))
    return { ...nothing, text: "Its server is too old for this", isOld: true };
  const state = linked.states.get(computer);
  const off = linked.off.find((one) => one.computer === computer);
  if (!state) {
    const place = (which: LinkSwitch): LinkSwitchPlace => {
      const isOn = !off?.[which] && isOnFarAway(computer, which, linked);
      return { isOn, canChange: isOn };
    };
    return {
      ...nothing,
      text: "Not connected",
      switches: { uses: place("uses"), takes: place("takes") },
      lines: off ? ["Switched off. It hears of this when it is next connected."] : [],
    };
  }
  const isReady = state.hub === hub;
  const hubState = picture.states.get(hub);
  const isJoined =
    computer === hub || !hubState || !!hubState.members?.some((one) => one.computer === computer);
  const place = (which: LinkSwitch): LinkSwitchPlace => {
    const isOn =
      linked.switching.has(switchKey(computer, which)) ||
      (isReady && state[which] && !off?.[which]);
    const isClosed = which === "takes" && state.closed !== undefined;
    return { isOn, canChange: isOn || (isReady && !isClosed) };
  };
  const switches = { uses: place("uses"), takes: place("takes") };
  const isUnconfirmed = (which: LinkSwitch) =>
    switches[which].isOn &&
    !linked.switching.has(switchKey(computer, which)) &&
    !linked.confirmed[which].has(computer);
  const { shares, turn, atOnce, most } = state;
  const hasSettings = shares !== undefined && turn !== undefined && atOnce !== undefined;
  return {
    ...(isReady && hasSettings && { settings: { shares, turn, atOnce, most } }),
    ...(!(isReady && isJoined) && { text: "Follows when it has joined the hub" }),
    switches,
    unconfirmed: linkSwitches.filter(isUnconfirmed),
    lines: [
      ...(state.closed === undefined ? [] : [state.closed]),
      ...(computer === hub && switches.uses.isOn
        ? ["Whoever controls the hub can then start work on your other computers."]
        : []),
      ...state.to.flatMap(({ message }) => (message === undefined ? [] : [message])),
      ...(linked.waiting.some(({ takes }) => takes === computer)
        ? ["It takes no new connections for a moment. This goes on by itself."]
        : []),
      ...keptApart(computer, state, names, linked),
    ],
    problems: problemsOf(computer, state, linked),
  };
}

/** What the notes of this app and the other computers tell of one that is not connected. */
function isOnFarAway(computer: string, which: LinkSwitch, linked: LinkedPicture): boolean {
  return (
    linked.confirmed[which].has(computer) ||
    [...linked.states.values()].some(({ to, from }) =>
      (which === "takes" ? to : from).some((one) => one.computer === computer),
    )
  );
}

function keptApart(
  computer: string,
  state: ComputerLinks,
  names: ReadonlyMap<string, string>,
  linked: LinkedPicture,
): string[] {
  const apart = [...linked.states].flatMap(([id, other]) => {
    const isApart = state.out.includes(id) || other.out.includes(computer);
    const wouldLink = (state.uses && other.takes) || (state.takes && other.uses);
    const name = names.get(id);
    return isApart && wouldLink && name !== undefined ? [name] : [];
  });
  return apart
    .sort((a, b) => a.localeCompare(b))
    .map((name) => `Kept apart from ${name}. Switch one of them off and on again to change that.`);
}

function problemsOf(
  computer: string,
  { problem }: ComputerLinks,
  linked: LinkedPicture,
): LinkedProblem[] {
  const found = new Map<string, LinkedProblem>();
  for (const { at, problem: one, pair } of linked.problems) {
    if (at !== computer) continue;
    const key = JSON.stringify(one);
    const pairs = [...(found.get(key)?.pairs ?? []), pair];
    found.set(key, { ...one, pairs });
  }
  const refusal = linked.refusals.get(computer);
  return [
    ...(refusal ? [{ ...refusal, pairs: [] }] : []),
    ...(problem === undefined ? [] : [{ message: problem, pairs: [] }]),
    ...found.values(),
  ];
}
