import { genAi } from "../genai.ts";
import { subjectOf, type Subject } from "./groups.ts";
import { lengthOf, type RecordedSpan, type Recording } from "./recording.ts";
import { agentWord, moment, spanWord, took, toolWord } from "./words.ts";

/** A part of the time of a turn. The parts add up to the whole. */
export interface Part {
  what: "waited_for_person" | "until_first_output" | "tool" | "agent" | "slept";
  words: string;
  ms: number;
}

export interface Node {
  span: RecordedSpan;
  /** Milliseconds, up to now while it has not ended. */
  ms: number;
  /** Where the time of a turn went, the longest first. */
  parts: Part[] | undefined;
  children: Node[];
}

const isTurn = ({ operation }: RecordedSpan) => operation === "invoke_agent";
const isShortInApp = (span: RecordedSpan) =>
  span.operation.startsWith("app_") &&
  span.attributes["error.type"] === undefined &&
  (lengthOf(span) ?? 0) < worthMs;
const turnId = /^[0-9a-f]{6,16}$/;
const traceStart = /^[0-9a-f]{17,32}$/;
const sessionStart = /^(?:session-\d+|[0-9a-f]{8}(?:-[0-9a-f-]{0,27})?)$/;

export type Found =
  | { kind: "session"; id: string; nodes: Node[] }
  | { kind: "work"; id: string; nodes: Node[] }
  | { kind: "none" }
  | { kind: "several"; ids: string[] };

/** Finds what an id, or its beginning, stands for: a session, or work with everything around it. */
export function story(recording: Recording, id: string, now: number): Found {
  const wanted = id.toLowerCase();
  const { spans } = recording;
  const byId = new Map(spans.map((span) => [span.id, span]));
  const childrenOf = new Map<string, RecordedSpan[]>();
  for (const span of spans) {
    if (!span.parent) continue;
    const list = childrenOf.get(span.parent);
    if (list) list.push(span);
    else childrenOf.set(span.parent, [span]);
  }
  for (const { name, span, attributes } of recording.events) {
    const turn = name === "turn_usage" && span ? byId.get(span) : undefined;
    if (turn) turn.attributes = { ...turn.attributes, ...attributes };
  }
  const node = (span: RecordedSpan, listed?: ReadonlySet<string>): Node => {
    const children = (childrenOf.get(span.id) ?? [])
      .filter((child) => !isTurn(child) || !listed?.has(child.id))
      .map((child) => node(child, listed));
    return {
      span,
      ms: lengthOf(span) ?? Math.max(0, now - span.start - span.slept),
      parts: isTurn(span) ? partsOf(span, children, now) : undefined,
      children,
    };
  };

  if (sessionStart.test(wanted)) {
    const ids = new Set(
      spans.flatMap(({ attributes }) => {
        const session = attributes[genAi.conversation];
        return session === wanted ||
          (wanted.length >= 8 && session?.startsWith(wanted) && !wanted.startsWith("session-"))
          ? [session!]
          : [];
      }),
    );
    if (ids.size > 1) return { kind: "several", ids: [...ids] };
    const [session] = ids;
    if (session !== undefined) {
      const own = spans.filter(({ attributes }) => attributes[genAi.conversation] === session);
      const members = new Set(own.map((span) => span.id));
      const inside = (span: RecordedSpan) => {
        for (let up = span.parent; up; up = byId.get(up)?.parent) if (members.has(up)) return true;
        return false;
      };
      return {
        kind: "session",
        id: session,
        nodes: own
          .filter((span) => isTurn(span) || (!inside(span) && !isShortInApp(span)))
          .map((span) => node(span, members)),
      };
    }
  }

  if (byId.has(wanted) || turnId.test(wanted)) {
    const hits = byId.has(wanted)
      ? [byId.get(wanted)!]
      : spans.filter((span) => span.id.startsWith(wanted));
    if (hits.length > 1) return { kind: "several", ids: hits.map((span) => span.id) };
    let [top] = hits;
    if (top) {
      while (!isTurn(top) && top.parent && byId.has(top.parent)) top = byId.get(top.parent)!;
      return { kind: "work", id: hits[0]!.id, nodes: [node(top)] };
    }
  }
  if (traceStart.test(wanted)) {
    const inTrace = spans.filter(({ trace }) => trace.startsWith(wanted));
    const tops = inTrace.filter(({ parent }) => !parent || !byId.has(parent));
    if (tops.length > 0)
      return { kind: "work", id: tops[0]!.id, nodes: tops.map((top) => node(top)) };
  }
  return { kind: "none" };
}

/** Gives each moment of a turn to one thing: a person first, then a tool, then the agent. */
function partsOf(turn: RecordedSpan, children: readonly Node[], now: number): Part[] {
  const end = turn.end ?? now;
  const during = children.flatMap(({ span }) => {
    const from = Math.max(turn.start, span.start);
    const to = Math.min(end, span.end ?? end);
    return to > from ? [{ span, from, to }] : [];
  });
  const waits = during.filter(({ span }) => span.operation === "wait_for_person");
  const tools = during.filter(({ span }) => span.operation === "execute_tool");
  const borders = [
    ...new Set([turn.start, end, ...during.flatMap(({ from, to }) => [from, to])]),
  ].sort((a, b) => a - b);
  const parts = new Map<string, Part>();
  const add = (what: Part["what"], words: string, ms: number) => {
    if (ms <= 0) return;
    const part = parts.get(words);
    if (part) part.ms += ms;
    else parts.set(words, { what, words, ms });
  };
  const first = turn.attributes["whaleshark.turn.first_output"];
  let beforeFirst = first === undefined ? 0 : first * 1000;
  for (const [index, from] of borders.slice(0, -1).entries()) {
    const to = borders[index + 1]!;
    const covers = (one: { from: number; to: number }) => one.from <= from && one.to >= to;
    if (waits.some(covers)) {
      add("waited_for_person", "waited for you", to - from);
      continue;
    }
    const tool = tools.find(covers);
    const silent = tool ? 0 : Math.min(beforeFirst, to - from);
    beforeFirst -= to - from;
    beforeFirst = Math.max(0, beforeFirst);
    add("until_first_output", "until the first word", silent);
    if (tool) add("tool", toolWord(tool.span.attributes), to - from);
    else add("agent", "the agent itself", to - from - silent);
  }
  const agent = parts.get("the agent itself");
  if (agent && turn.slept > 0) {
    const slept = Math.min(turn.slept, agent.ms);
    agent.ms -= slept;
    if (agent.ms <= 0) parts.delete(agent.words);
    add("slept", "the computer slept", slept);
  }
  return [...parts.values()].sort((a, b) => b.ms - a.ms);
}

const shortest = 0.01;

export function partsText({ ms, parts = [], span }: Node): string {
  const whole = took(parts.reduce((sum, part) => sum + part.ms, 0) || ms);
  const worth = parts.filter((part) => part.ms >= ms * shortest);
  const told = worth.map((part) =>
    part.what === "waited_for_person"
      ? `${took(part.ms)} waited for you`
      : `${took(part.ms)} ${part.words}`,
  );
  return `${whole}${span.end === undefined ? " so far" : ""}${told.length ? `: ${told.join(", ")}` : ""}`;
}

function outcomeText({ end, attributes }: RecordedSpan): string {
  if (end === undefined) return "not ended";
  const outcome = attributes["whaleshark.outcome"];
  const error = attributes["error.type"];
  const code = attributes["process.exit.code"];
  if (error === "cut_off") return "cut off, because the server ended";
  if (error !== undefined)
    return `FAILED: ${error === "_OTHER" ? "an error without a name" : error}${code === undefined ? "" : `, exit code ${code}`}`;
  return outcome === undefined || outcome === "done" ? "" : outcome.replaceAll("_", " ");
}

const amount = (value: number) => value.toLocaleString("en-US");

function turnHead(node: Node, marked: string | undefined): string[] {
  const { span } = node;
  const { attributes } = span;
  const used = attributes[genAi.inputTokens];
  const count = attributes["whaleshark.turn.tools"] ?? 0;
  const failed = attributes["whaleshark.turn.tools_failed"] ?? 0;
  const facts = [
    outcomeText(span) || "done",
    count > 0 &&
      `${count === 1 ? "1 tool" : `${count} tools`}${failed ? `, ${failed} failed` : ""}`,
    used !== undefined &&
      `${amount(used)} tokens in, ${amount(attributes[genAi.outputTokens] ?? 0)} out`,
  ].filter(Boolean);
  const model = attributes[genAi.model];
  return [
    `${moment(span.start)}  turn ${span.id} of ${agentWord(attributes[genAi.agent])}${model ? `, ${model}` : ""}${marked === span.id ? "  <- this" : ""}`,
    `  ${partsText(node)}`,
    `  ${facts.join("; ")}`,
  ];
}

function rows(
  node: Node,
  root: RecordedSpan,
  depth: number,
  keep: (node: Node) => boolean,
  marked: string | undefined,
): string[] {
  const { span } = node;
  const line = [
    `${"  ".repeat(depth)}at ${took(Math.max(0, span.start - root.start))}`,
    spanWord(span),
    `${took(node.ms)}${span.end === undefined ? " so far" : ""}`,
    outcomeText(span),
    span.id,
    marked === span.id && "<- this",
  ]
    .filter(Boolean)
    .join("  ");
  return [
    line,
    ...node.children.filter(keep).flatMap((child) => rows(child, root, depth + 1, keep, marked)),
  ];
}

const everything = () => true;
const worthOfTurn = 0.1;
const worthMs = 1000;

function nodeLines(node: Node, whole: boolean, marked: string | undefined): string[] {
  const { span, children } = node;
  if (!isTurn(span)) return [`${moment(span.start)}`, ...rows(node, span, 1, everything, marked)];
  const keep = whole
    ? everything
    : (child: Node) =>
        child.span.attributes["error.type"] !== undefined ||
        child.span.end === undefined ||
        (child.ms >= worthMs && child.ms >= node.ms * worthOfTurn);
  const shown = children.filter(keep);
  const left = children.length - shown.length;
  return [
    ...turnHead(node, marked),
    ...shown.flatMap((child) => rows(child, span, 2, everything, marked)),
    ...(left > 0 ? [`    and ${left} more that were short: record show ${span.id}`] : []),
  ];
}

const shownOfSession = 20;

export function storyText(found: Extract<Found, { nodes: Node[] }>): string {
  if (found.kind === "work")
    return found.nodes.flatMap((node) => nodeLines(node, true, found.id)).join("\n");
  const shown = found.nodes.slice(-shownOfSession);
  const left = found.nodes.length - shown.length;
  const turns = found.nodes.filter(({ span }) => isTurn(span));
  return [
    `Session ${found.id}: ${turns.length === 1 ? "1 turn" : `${turns.length} turns`}`,
    ...(left > 0
      ? [`The last ${shownOfSession} of ${found.nodes.length} entries. --json gives all.`]
      : []),
    ...shown.flatMap((node) => ["", ...nodeLines(node, false, undefined)]),
  ].join("\n");
}

const seconds = (ms: number) => Math.round(ms) / 1000;

interface NodeJson extends Subject {
  id: string;
  trace: string;
  start: string;
  end: string | null;
  seconds: number;
  version: string | null;
  error: string | null;
  outcome: string | null;
  parts?: { what: Part["what"]; words: string; seconds: number }[];
  attributes: RecordedSpan["attributes"];
  children: NodeJson[];
}

export function nodeJson({ span, ms, parts, children }: Node): NodeJson {
  return {
    id: span.id,
    trace: span.trace,
    ...subjectOf(span),
    start: new Date(span.start).toISOString(),
    end: span.end === undefined ? null : new Date(span.end).toISOString(),
    seconds: seconds(ms),
    version: span.version ?? null,
    error: span.attributes["error.type"] ?? null,
    outcome: span.attributes["whaleshark.outcome"] ?? null,
    ...(parts && {
      parts: parts.map(({ what, words, ms }) => ({ what, words, seconds: seconds(ms) })),
    }),
    attributes: span.attributes,
    children: children.map(nodeJson),
  };
}
