import type { Head, TurnPoint } from "./store.ts";

export interface Turns {
  /** The turns of the session's agent, oldest first. */
  turns: readonly TurnPoint[];
  /** Whether the first of them is the first that this agent ever had. */
  whole: boolean;
  /** The change of agent they began with, as its `seq`, or 0. */
  switchedAt: number;
  /** What the agent's next turn goes on from now, or undefined while a turn runs. */
  now?: Head;
}

const own = ({ reference, point }: TurnPoint, kind: "before" | "after"): Head | undefined =>
  reference !== undefined && point && kind in point
    ? { copyOf: { reference, upTo: point } }
    : undefined;

/** The conversation as it was right before a turn, when the agent can go back to it. */
export function headBefore(all: Turns, index: number): Head | undefined {
  const { turns, whole, switchedAt } = all;
  const earlier = turns.slice(0, index).findLastIndex(({ untaken }) => !untaken);
  if (earlier === -1 && whole) return switchedAt ? { handover: switchedAt } : {};
  return own(turns[index]!, "before") ?? (earlier === -1 ? undefined : headAfter(all, earlier));
}

/** The conversation as it was right after a turn. */
export function headAfter(all: Turns, index: number): Head | undefined {
  const { turns, now } = all;
  const turn = turns[index]!;
  if (turn.untaken) {
    const earlier = turns.slice(0, index).findLastIndex(({ untaken }) => !untaken);
    return earlier === -1 ? undefined : headAfter(all, earlier);
  }
  const next = turns.findIndex(({ untaken }, at) => at > index && !untaken);
  return own(turn, "after") ?? (next === -1 ? now : own(turns[next]!, "before"));
}
