import {
  binLength,
  type DiagnosticsReport,
  type Finding,
  type LongTurn,
  type PartTimes,
  type Thing,
} from "@whaleshark/protocol";
import { addParts, totalOf } from "./parts";

export interface Read {
  machine: string;
  name: string;
  report: DiagnosticsReport;
}

export interface Column {
  start: number;
  parts: PartTimes;
}

export interface MergedThing {
  key: string;
  name: string;
  usual: number;
  slow: number;
  /** By column. */
  line: (number | null)[];
  /** Undefined when it was too little to compare with. */
  before: number | undefined;
  slower: { name: string; times: number; machine: string | undefined } | undefined;
}

export interface Merged {
  findings: (Read & { finding: Finding })[];
  columns: Column[];
  things: MergedThing[];
  turns: (Omit<Read, "report"> & { turn: LongTurn })[];
  /** The computers whose record is too young to compare. */
  young: string[];
}

const mostThings = 8;
const mostTurns = 5;

type Bins = Thing["bins"];

/** The length that the given part of all lengths does not pass, to within a few percent. */
function lengthAt(bins: Bins, part: number): number {
  const sorted = [...bins].sort(([a], [b]) => a - b);
  let left = sorted.reduce((sum, [, count]) => sum + count, 0) * part;
  for (const [bin, count] of sorted) {
    left -= count;
    if (left <= 1e-9) return binLength(bin);
  }
  return 0;
}

/** The middle one, where each counts as often as it was measured. */
function middle(values: readonly { ms: number; count: number }[]): number | null {
  const sorted = [...values].sort((a, b) => a.ms - b.ms);
  let left = sorted.reduce((sum, { count }) => sum + count, 0) / 2;
  for (const { ms, count } of sorted) {
    left -= count;
    if (left <= 1e-9) return ms;
  }
  return null;
}

function mergeThing(
  found: readonly (Read & { thing: Thing })[],
  starts: readonly number[],
  several: boolean,
): MergedThing {
  const [first] = found;
  const { key, name, usual, slow } = first!.thing;
  const alone = found.length === 1;
  const before = found.flatMap(({ thing }) => (thing.before ? [thing.before] : []));
  const bins = found.flatMap(({ thing }) => thing.bins);
  const slower = found
    .flatMap(({ thing, name }) => (thing.slower ? [{ ...thing.slower, machine: name }] : []))
    .sort((a, b) => b.times - a.times)[0];
  return {
    key,
    name,
    usual: alone ? usual : lengthAt(bins, 0.5),
    slow: alone ? slow : lengthAt(bins, 0.95),
    line: starts.map((start) =>
      middle(
        found.flatMap(({ thing, report }) => {
          const at = report.columns.findIndex((column) => column.start === start);
          return thing.line[at] ?? [];
        }),
      ),
    ),
    before:
      before.length < found.length
        ? undefined
        : alone
          ? before[0]!.usual
          : lengthAt(
              before.flatMap((one) => one.bins),
              0.5,
            ),
    slower: slower && { ...slower, machine: several ? slower.machine : undefined },
  };
}

const rank = ({ finding }: { finding: Finding }) =>
  finding.kind === "slower" ? 2 : finding.why === "server" ? 0 : 1;
const isFirstWord = ({ key }: Thing) => key.startsWith("first_word");

/** What several computers told, as one. */
export function merge(reads: readonly Read[]): Merged {
  const columns = new Map<number, PartTimes[]>();
  for (const { report } of reads)
    for (const { start, parts } of report.columns)
      columns.set(start, [...(columns.get(start) ?? []), parts]);
  const starts = [...columns.keys()].sort((a, b) => a - b);

  const things = new Map<string, (Read & { thing: Thing })[]>();
  const all = reads.flatMap((read) => read.report.things.map((thing) => ({ ...read, thing })));
  for (const one of [
    ...all.filter(({ thing }) => isFirstWord(thing)),
    ...all.filter(({ thing }) => !isFirstWord(thing)),
  ])
    things.set(one.thing.key, [...(things.get(one.thing.key) ?? []), one]);

  return {
    findings: reads
      .flatMap((read) => read.report.findings.map((finding) => ({ ...read, finding })))
      .sort((a, b) => rank(a) - rank(b)),
    columns: starts.map((start) => ({ start, parts: addParts(columns.get(start)!) })),
    things: [...things.values()]
      .map((found) => mergeThing(found, starts, reads.length > 1))
      .slice(0, mostThings),
    turns: reads
      .flatMap(({ machine, name, report }) => report.turns.map((turn) => ({ machine, name, turn })))
      .sort((a, b) => b.turn.ms - a.turn.ms)
      .slice(0, mostTurns),
    young: reads.filter(({ report }) => !report.compared).map(({ name }) => name),
  };
}

export const isEmpty = ({ findings, columns, things, turns }: Merged) =>
  findings.length === 0 &&
  things.length === 0 &&
  turns.length === 0 &&
  columns.every(({ parts }) => totalOf(parts) === 0);
