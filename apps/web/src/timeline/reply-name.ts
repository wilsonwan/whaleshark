import type { AgentLook } from "@whaleshark/protocol";
import { lowerBound, type HeldTimeline } from "./merge";
import type { AgentMessage } from "./model";

export interface AgentNames {
  current: string;
  look: (id: string) => AgentLook;
}

type History = Pick<HeldTimeline, "switches" | "from" | "gap">;

function writerAt(seq: number, { switches, from, gap }: History, current: string) {
  const afterReply = seq + 1;
  const earlier = gap && afterReply < gap.tail;
  if (afterReply < from || (earlier && seq > gap.before)) return;
  const start = gap && !earlier ? gap.tail : from;
  const end = earlier ? gap.before : Infinity;
  const index = lowerBound(switches, seq);
  const previous = switches[index - 1];
  if (previous && previous.seq >= start) return previous.to.id;
  const next = switches[index];
  if (next && next.seq < end) return next.from.id;
  if (!earlier) return current;
}

export function replyNameFor(history: History, { current, look }: AgentNames) {
  return ({ seq, author }: AgentMessage) => {
    const writer = writerAt(seq, history, current);
    return (writer && look(writer).name) || author;
  };
}
