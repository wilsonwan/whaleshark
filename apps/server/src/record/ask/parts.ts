import type { TurnPart } from "@whaleshark/protocol";
import type { Gap, RecordedSpan } from "./recording.ts";
import { toolWord } from "./words.ts";

/** A part of the time of a turn. The parts add up to the whole. */
export interface Part {
  what: "waited_for_person" | "until_first_output" | "tool" | "agent" | "slept";
  words: string;
  ms: number;
}

/** A stretch of a turn that went to one thing. */
export interface Segment {
  what: Part["what"];
  words: string;
  /** Which part of the Diagnostics page it is in. Undefined while the computer slept. */
  part: TurnPart | undefined;
  from: number;
  to: number;
}

type Kind = Omit<Segment, "from" | "to">;

const waited: Kind = { what: "waited_for_person", words: "waited for you", part: "person" };
const silent: Kind = {
  what: "until_first_output",
  words: "until the first word",
  part: "first",
};
const itself: Kind = { what: "agent", words: "the agent itself", part: "agent" };
const asleep: Kind = { what: "slept", words: "the computer slept", part: undefined };

function toolKind({ attributes }: RecordedSpan): Kind {
  const part = attributes["whaleshark.command.kind"] === "test" ? "tests" : "tools";
  return { what: "tool", words: toolWord(attributes), part };
}

/**
 * Gives each moment of a turn to one thing, in the order of time: sleep first, then a person, then
 * a tool, then the agent. Of tools at the same time it is the one that began first.
 */
export function segmentsOf(
  turn: RecordedSpan,
  children: readonly RecordedSpan[],
  sleep: readonly Gap[],
  now: number,
): Segment[] {
  const end = Math.max(turn.start, turn.end ?? now);
  const cut = <T extends Gap>(one: T) => ({
    ...one,
    from: Math.max(turn.start, one.from),
    to: Math.min(end, one.to),
  });
  const real = ({ from, to }: Gap) => to > from;
  const during = (operation: RecordedSpan["operation"]) =>
    children
      .filter((span) => span.operation === operation)
      .map((span) => cut({ span, from: span.start, to: span.end ?? end }))
      .filter(real)
      .sort((a, b) => a.from - b.from);
  const gaps = sleep.map(cut).filter(real);
  const waits = during("wait_for_person");
  const tools = during("execute_tool");
  const borders = [
    ...new Set([
      turn.start,
      end,
      ...[...gaps, ...waits, ...tools].flatMap(({ from, to }) => [from, to]),
    ]),
  ].sort((a, b) => a - b);

  const segments: Segment[] = [];
  const add = (kind: Kind, from: number, to: number) => {
    if (to <= from) return;
    const last = segments.at(-1);
    if (last?.words === kind.words && last.to === from) last.to = to;
    else segments.push({ ...kind, from, to });
  };
  let untilFirst = (turn.attributes["whaleshark.turn.first_output"] ?? 0) * 1000;
  for (const [index, from] of borders.slice(0, -1).entries()) {
    const to = borders[index + 1]!;
    const covers = (one: Gap) => one.from <= from && one.to >= to;
    if (gaps.some(covers)) add(asleep, from, to);
    else if (waits.some(covers)) add(waited, from, to);
    else {
      const tool = tools.find(covers);
      if (tool) add(toolKind(tool.span), from, to);
      else {
        const spoke = Math.min(to, from + untilFirst);
        add(silent, from, spoke);
        add(itself, spoke, to);
      }
      untilFirst = Math.max(0, untilFirst - (to - from));
    }
  }
  return segments;
}

/** The longest first. */
export function partsOf(segments: readonly Segment[]): Part[] {
  const parts = new Map<string, Part>();
  for (const { what, words, from, to } of segments) {
    const part = parts.get(words);
    if (part) part.ms += to - from;
    else parts.set(words, { what, words, ms: to - from });
  }
  return [...parts.values()].sort((a, b) => b.ms - a.ms);
}
