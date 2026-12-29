import type { AgentLook } from "@whaleshark/protocol";
import { lowerBound, type HeldTimeline } from "./merge";
import type { AgentMessage } from "./model";

export interface AgentNames {
  current: string | undefined;
  look: (id: string) => AgentLook;
}

type History = Pick<HeldTimeline, "switches" | "ranges"> & { catchingUp?: boolean };

function writerAt(
  seq: number,
  { switches, ranges, catchingUp }: History,
  current: string | undefined,
) {
  const range = ranges.findLast(({ from }) => from <= seq + 1);
  if (!range || seq > range.before) return;
  const index = lowerBound(switches, seq);
  const previous = switches[index - 1];
  if (previous && previous.seq >= range.from) return previous.to.id;
  const next = switches[index];
  if (next && next.seq < range.before) return next.from.id;
  if (range.before === Infinity && !catchingUp) return current;
}

export function replyNameFor(history: History, { current, look }: AgentNames) {
  return ({ seq, author }: AgentMessage) => {
    const writer = writerAt(seq, history, current);
    return (writer && look(writer).name) || author;
  };
}
