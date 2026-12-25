import type { ShareTurn } from "@whaleshark/protocol";
import type { Described } from "./describe.ts";

export interface Candidate {
  computer: string;
  name: string;
  isHere: boolean;
  /** Undefined when it did not answer. */
  described: Described | undefined;
  /** What was given to it and is not among its working sessions yet. */
  given: number;
  isOftenAway: boolean;
}

export interface Wanted {
  /** Undefined when only this computer has the project, or the work that the session begins at. */
  project: string | undefined;
  agent: string;
  /** The only computers that count. All of them when absent. */
  among?: readonly string[];
}

export type Choice =
  | { is: "chosen"; computer: string }
  | { is: "full" }
  /** No computer could take it, also when none were busy. */
  | { is: "none"; why: string[] };

const turnPoints: Record<Exclude<ShareTurn, "never">, number> = {
  prefer: 25,
  normal: 0,
  less: -25,
};

/** Why a computer cannot take the work however long one waits, or undefined. */
function outBecause({ name, isHere, described }: Candidate, wanted: Wanted): string | undefined {
  if (!described) return `${name} cannot be reached now`;
  const { turn, atOnce, projects, agents } = described;
  if (turn === undefined || atOnce === undefined) return `${name} needs an update of Whaleshark`;
  if (turn === "never") return `${name} is never chosen by itself`;
  if (!isHere && !projects.some(({ key }) => key === wanted.project))
    return wanted.project === undefined
      ? `${name} cannot get this work`
      : `${name} does not have the folder`;
  const agent = agents.find(({ id }) => id === wanted.agent);
  if (!agent?.isReady) return `${wanted.agent} is not ready on ${name}`;
  if (agent.isAtLimit) return `${wanted.agent} is at its limit on ${name}`;
  return undefined;
}

function roomOf({ described, given }: Candidate) {
  const { working, atOnce = 1, turn = "normal", ...busy } = described!;
  const agents = working + given;
  const used = Math.min(100, Math.max(busy.cpuPercent, busy.waitPercent ?? 0));
  const free = Math.min(100 - used, busy.memoryFreePercent);
  return {
    isFull: agents >= atOnce,
    points: free - (100 / atOnce) * agents + (turn === "never" ? 0 : turnPoints[turn]),
  };
}

/** The computer with the most room. One that is often away comes last. */
export function choose(candidates: readonly Candidate[], wanted: Wanted): Choice {
  const why: string[] = [];
  const able = candidates.filter((one) => {
    const reason = outBecause(one, wanted);
    if (reason !== undefined) why.push(reason);
    return reason === undefined;
  });
  if (!able.length) return { is: "none", why };
  const [best] = able
    .map((one) => ({ ...one, room: roomOf(one) }))
    .filter(({ room }) => !room.isFull)
    .sort(
      (a, b) =>
        Number(a.isOftenAway) - Number(b.isOftenAway) ||
        b.room.points - a.room.points ||
        Number(b.isHere) - Number(a.isHere),
    );
  return best ? { is: "chosen", computer: best.computer } : { is: "full" };
}
