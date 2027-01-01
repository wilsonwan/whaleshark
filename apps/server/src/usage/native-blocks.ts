import type { NativeUsage } from "./native-log.ts";
import { Block, blockBudget, quarter, type Share, startOf } from "./report-sums.ts";

type Rows = NativeUsage[];

interface Saved {
  first: number;
  last: number;
  length: number;
  shares: Share[];
  bytes: number;
  cuts?: Map<string, number>;
}

interface Index {
  slots: Map<number, Saved>;
  ready: boolean;
  split: Set<number>;
  bytes: number;
}

const sources = new WeakMap<Rows, Rows[]>();
const cached = new WeakMap<Rows, Index>();
const full = new WeakSet<Rows>();

export function forgetRows(rows: Rows) {
  cached.delete(rows);
  full.delete(rows);
}

export function mergedRows(rows: Rows, groups: Rows[]) {
  sources.set(rows, groups);
}

function sameAnswer(a: NativeUsage, b: NativeUsage) {
  return (
    a.at === b.at &&
    a.agent === b.agent &&
    a.session === b.session &&
    a.model === b.model &&
    a.cwd === b.cwd &&
    a.input === b.input &&
    a.output === b.output &&
    a.read === b.read &&
    a.write === b.write &&
    a.fast === b.fast &&
    a.cost === b.cost
  );
}

/** Both snapshots are oldest first. An append keeps every earlier row in its original position. */
export function revisedRows(previous: Rows, rows: Rows, appended = false) {
  const saved = cached.get(previous);
  if (!saved) return;
  const keep = new Map(saved.slots);
  if (appended) {
    keep.delete(startOf(rows[previous.length]!.at));
  } else {
    let i = 0,
      j = 0;
    while (i < previous.length || j < rows.length) {
      const left = previous[i],
        right = rows[j];
      if (left === right || (left && right && sameAnswer(left, right))) {
        i++;
        j++;
      } else if (left && (!right || left.at <= right.at)) {
        keep.delete(startOf(left.at));
        i++;
      } else if (right) {
        keep.delete(startOf(right.at));
        j++;
      }
    }
  }
  let bytes = 0;
  for (const slot of keep.values()) bytes += slot.bytes;
  cached.set(rows, { slots: keep, ready: false, split: saved.split, bytes });
}

function unchanged(slot: Saved, boundaries?: Map<string, number>) {
  if (slot.cuts) {
    for (const [reference, at] of slot.cuts) if (boundaries?.get(reference) !== at) return false;
  }
  if (boundaries && boundaries.size !== slot.cuts?.size) {
    for (const part of slot.shares) {
      const reference = part.agent + ":" + part.session;
      if (boundaries.has(reference) && !slot.cuts?.has(reference)) return false;
    }
  }
  return true;
}

function reusable(index: Index, cuts: Map<number, Map<string, number>>) {
  if (!index.ready) return false;
  for (const start of index.split) if (!cuts.has(start)) return false;
  for (const [start, boundaries] of cuts) {
    const slot = index.slots.get(start);
    if (slot && !unchanged(slot, boundaries)) return false;
  }
  return true;
}

export function addNative(part: Share, row: NativeUsage) {
  part.add(row.input, row.output, row.read, row.write, row.cost, row.fast);
  part.countTurn();
}

export interface Source {
  rows: Rows;
  slots: Map<number, Saved>;
}

export async function nativeBlocks(
  rows: Rows,
  agent: string | undefined,
  owned: Map<string, number>,
  step: number,
  pause: () => Promise<void>,
): Promise<Source[] | undefined> {
  if (full.has(rows)) return;
  const cuts = new Map<number, Map<string, number>>();
  for (const [reference, at] of owned) {
    if (at % quarter === 0) continue;
    const start = startOf(at);
    let boundary = cuts.get(start);
    if (!boundary) cuts.set(start, (boundary = new Map<string, number>()));
    boundary.set(reference, at);
  }
  const groups = sources.get(rows) ?? [rows];
  const totalBytes = (except?: Rows) => {
    let total = 0;
    for (const group of groups) if (group !== except) total += cached.get(group)?.bytes ?? 0;
    return total;
  };
  if (totalBytes() > blockBudget) return overflow();
  const result: Source[] = [];
  let visited = 0;
  for (const group of groups) {
    if (agent && group !== rows && group[0]?.agent !== agent) continue;
    const previous = cached.get(group);
    if (previous && reusable(previous, cuts)) {
      result.push({ rows: group, slots: previous.slots });
      continue;
    }
    const available = blockBudget - totalBytes(group);
    const slots = new Map<number, Saved>();
    const split = new Set<number>();
    let weight = 0;
    for (let i = 0; i < group.length;) {
      const start = startOf(group[i]!.at);
      const slot = previous?.slots.get(start);
      const boundaries = cuts.get(start);
      let current: Saved;
      if (slot && unchanged(slot, boundaries)) current = slot;
      else {
        const budget = available - weight;
        const stop = start + quarter;
        let end = i;
        let deferred: { from: number; latest: Map<string, number>; bytes: number } | undefined;
        let applied: Map<string, number> | undefined;
        const block = new Block();
        while (end < group.length && group[end]!.at < stop) {
          if (++visited >= step) {
            await pause();
            visited = 0;
          }
          const row = group[end++]!;
          if (boundaries) {
            const reference = row.agent + ":" + row.session;
            const at = boundaries.get(reference);
            if (at !== undefined) {
              applied ??= new Map();
              if (!applied.has(reference)) {
                block.bytes += 64 + 2 * reference.length;
                if (block.bytes > budget) return overflow();
                applied.set(reference, at);
              }
              if (row.at >= at) continue;
            }
          }
          if (row.agent === "copilot") {
            deferred ??= { from: end - 1, latest: new Map(), bytes: 0 };
            const key = JSON.stringify([row.session, row.model]);
            if (!deferred.latest.has(key)) deferred.bytes += 64 + 2 * key.length;
            deferred.latest.set(key, row.at);
            if (block.bytes + deferred.bytes > budget) return overflow();
          } else if (!deferred) {
            addNative(block.group(row.at, row.agent, row.model, row.session, row.cwd), row);
            if (block.bytes > budget) return overflow();
          }
        }
        if (deferred) {
          for (let j = deferred.from; j < end; j++) {
            if (++visited >= step) {
              await pause();
              visited = 0;
            }
            const row = group[j]!;
            if (applied && row.at >= (applied.get(row.agent + ":" + row.session) ?? Infinity))
              continue;
            if (
              row.agent === "copilot" &&
              deferred.latest.get(JSON.stringify([row.session, row.model])) !== row.at
            )
              continue;
            addNative(block.group(row.at, row.agent, row.model, row.session, row.cwd), row);
            if (block.bytes + deferred.bytes > budget) return overflow();
          }
        }
        current = {
          first: group[i]!.at,
          last: group[end - 1]!.at,
          length: end - i,
          shares: block.shares,
          bytes: block.bytes,
          cuts: applied,
        };
      }
      slots.set(start, current);
      if (current.cuts) split.add(start);
      weight += current.bytes;
      if (weight > available) return overflow();
      i += current.length;
    }
    if (weight + totalBytes(group) > blockBudget) return overflow();
    cached.set(group, { slots, ready: true, split, bytes: weight });
    result.push({ rows: group, slots });
  }
  return result;

  function overflow() {
    full.add(rows);
    return undefined;
  }
}
