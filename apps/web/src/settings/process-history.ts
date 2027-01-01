import type { ComputerProcess, ComputerProcesses } from "@whaleshark/protocol";
import type { ConnectionStatus } from "../sessions";

export type LiveProcess = ComputerProcess & { readRate?: number; writeRate?: number };
export interface Reading {
  at: number;
  rows: LiveProcess[];
  processor?: number;
  bytes?: number;
  readRate?: number;
  writeRate?: number;
  speedLimit?: number;
  continuous: boolean;
}
const history = new WeakMap<ConnectionStatus, Reading[]>();
function sum(rows: LiveProcess[], field: "processor" | "bytes" | "readRate" | "writeRate") {
  if (!rows.length) return 0;
  let total: number | undefined;
  for (const row of rows) {
    const value = row[field];
    if (value !== undefined) total = (total ?? 0) + value;
  }
  return total;
}
export function rememberProcesses(
  connection: ConnectionStatus,
  result: ComputerProcesses,
  continuous: boolean,
) {
  const at = result.sampledAt;
  const saved = history.get(connection) ?? [];
  const last = saved.at(-1);
  const elapsed = at - (last?.at ?? at);
  const joined = continuous && elapsed > 0 && elapsed < 2500;
  const before = new Map(joined ? last?.rows.map((row) => [row.id, row]) : []);
  function rate(value?: number, old?: number) {
    if (value !== undefined && old !== undefined && value >= old)
      return Math.round(((value - old) * 1000) / elapsed);
  }
  const rows = result.processes.map((row) => {
    const previous = before.get(row.id);
    return {
      ...row,
      readRate: rate(row.readBytes, previous?.readBytes),
      writeRate: rate(row.writtenBytes, previous?.writtenBytes),
    };
  });
  const next =
    elapsed < 0 ? [] : saved.filter((sample) => sample.at >= at - 3600000 && sample.at < at);
  next.push({
    at,
    continuous: joined,
    rows,
    speedLimit: result.speedLimit,
    processor: sum(rows, "processor"),
    bytes: sum(rows, "bytes"),
    readRate: sum(rows, "readRate"),
    writeRate: sum(rows, "writeRate"),
  });
  history.set(connection, next);
  return next;
}

type Ranked = {
  row: LiveProcess;
  time?: number;
  at: number;
  duration: number;
  peak?: number;
  memory?: number;
  finished: boolean;
};
function peak(value?: number, before?: number) {
  return value === undefined ? before : Math.max(value, before ?? 0);
}
export function interval(samples: Reading[], minutes: number) {
  const latest = samples.at(-1)!;
  const start = latest.at - minutes * 60000;
  const ranking = new Map<string, Ranked>();
  const bars = Array.from(
    { length: 60 },
    (): { processor?: number; bytes?: number; disk?: number } => ({}),
  );
  let previous: Reading | undefined;
  for (const sample of samples) {
    if (sample.at < start) continue;
    const bar = bars[Math.min(59, Math.floor((sample.at - start) / (minutes * 1000)))]!;
    bar.processor = peak(sample.processor, bar.processor);
    bar.bytes = peak(sample.bytes, bar.bytes);
    if (sample.readRate !== undefined || sample.writeRate !== undefined)
      bar.disk = peak((sample.readRate ?? 0) + (sample.writeRate ?? 0), bar.disk);
    for (const row of sample.rows) {
      const prior = ranking.get(row.id);
      const entry: Ranked = prior ?? {
        row,
        at: sample.at,
        duration: 0,
        finished: true,
      };
      const old = prior ? prior.row.cpuMs : 0;
      if (
        sample.continuous &&
        previous &&
        (!prior || prior.at === previous.at) &&
        old !== undefined &&
        row.cpuMs !== undefined &&
        row.cpuMs >= old
      ) {
        entry.time = (entry.time ?? 0) + row.cpuMs - old;
        entry.duration += sample.at - previous.at;
      }
      entry.peak = peak(row.processor, entry.peak);
      entry.memory = peak(row.bytes, entry.memory);
      entry.finished = sample !== latest;
      entry.row = row;
      entry.at = sample.at;
      ranking.set(row.id, entry);
    }
    previous = sample;
  }
  return { bars, ranked: [...ranking.values()].sort((a, b) => (b.time ?? -1) - (a.time ?? -1)) };
}

export function branches(rows: LiveProcess[]) {
  const nodes = new Map(
    rows.map((row) => [row.id, { row, children: [] as string[], busy: row.processor ?? 0 }]),
  );
  const roots: string[] = [];
  for (const node of nodes.values()) {
    const parent = node.row.parent && nodes.get(node.row.parent);
    if (!parent) roots.push(node.row.id);
    else parent.children.push(node.row.id);
  }
  function sort(ids: string[]) {
    let busy = 0;
    for (const id of ids) {
      const node = nodes.get(id)!;
      node.busy += sort(node.children);
      busy += node.busy;
    }
    ids.sort((a, b) => nodes.get(b)!.busy - nodes.get(a)!.busy);
    return busy;
  }
  sort(roots);
  return { nodes, roots };
}
