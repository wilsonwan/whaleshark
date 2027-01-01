import { statfs } from "node:fs/promises";
import type { PortLaunch } from "./port-launches.ts";
import type { ComputerUse, ComputerProcess } from "@whaleshark/protocol";
import { space, type Space, counterReader, type Counters } from "./computer-counters.ts";

type Share = ComputerUse["other"];
async function dataDisk(folder: string) {
  const { blocks, bavail, bsize } = await statfs(folder);
  return space(blocks * bsize, bavail * bsize);
}

const percent = (used: number, total: number) => Math.min(100, Math.round((100 * used) / total));
const filled = (value: Space | undefined) =>
  value && percent(value.total - value.free, value.total);

function shares(
  current: Counters,
  previous: Counters | undefined,
  roots: Map<number | string, string>,
  elapsed: number,
  tracked: Map<number, string>,
) {
  const baseline = elapsed <= 5000 ? previous : undefined;
  const total = current.cpu && baseline?.cpu ? current.cpu.total - baseline.cpu.total : 0;
  const busy = current.cpu && baseline?.cpu ? total - (current.cpu.idle - baseline.cpu.idle) : -1;
  const processor = total > 0 && busy >= 0 && busy <= total ? percent(busy, total) : undefined;
  const capacity = current.unitsPerMs === undefined ? total : elapsed * current.unitsPerMs;
  const grouped = new Map<string, { ticks: number | null; bytes?: number }>();
  const processes = current.processes;
  if (!processes) return { processor, sessions: [], other: {} };
  const credited = new Map<number, number>();
  for (const [pid, owner] of tracked) {
    const before = previous?.processes?.get(pid);
    if (!before) continue;
    if (processes.get(pid)?.start === before.start) {
      if (!roots.has(pid)) roots.set(pid, owner);
    } else if (baseline && before.reaped !== undefined) {
      let parent = before.parent;
      for (let depth = 0; depth < 128 && tracked.get(parent) === owner; depth++) {
        const ancestor = baseline.processes?.get(parent);
        if (!ancestor) break;
        if (processes.get(parent)?.start === ancestor.start) {
          credited.set(parent, (credited.get(parent) ?? 0) + before.ticks + before.reaped);
          break;
        }
        parent = ancestor.parent;
      }
    }
  }
  tracked.clear();
  for (const [pid, program] of processes) {
    let owner = roots.get(pid);
    let parent = program.parent;
    for (let depth = 0; !owner && parent > 1 && depth < 128; depth++) {
      const ancestor = processes.get(parent);
      if (!ancestor || ancestor.start > program.start) break;
      owner = roots.get(parent);
      parent = ancestor.parent;
    }
    if (!owner) continue;
    tracked.set(pid, owner);
    const row = grouped.get(owner) ?? { ticks: 0 };
    const before = baseline?.processes?.get(pid);
    const from =
      before?.start === program.start
        ? before.ticks
        : baseline?.sampleStart !== undefined && program.start > baseline.sampleStart
          ? 0
          : undefined;
    if (from === undefined || program.ticks < from || capacity <= 0) row.ticks = null;
    else if (row.ticks !== null) {
      const previousChildren = before?.start === program.start ? before.reaped : 0;
      const children = (program.reaped ?? 0) - (previousChildren ?? 0) - (credited.get(pid) ?? 0);
      row.ticks += program.ticks - from + Math.max(0, children);
    }
    if (program.bytes !== undefined) row.bytes = (row.bytes ?? 0) + program.bytes;
    grouped.set(owner, row);
  }
  const other: Share = {
    processor,
    bytes: current.memory && current.memory.total - current.memory.free,
  };
  const rows: ComputerUse["sessions"] = [];
  let ticks = 0;
  for (const [session, row] of grouped) {
    if (row.ticks === null) delete other.processor;
    if (row.ticks === null && row.bytes === undefined) continue;
    if (row.bytes !== undefined && other.bytes !== undefined) other.bytes -= row.bytes;
    ticks += row.ticks ?? 0;
    rows.push({
      session,
      bytes: row.bytes,
      processor: row.ticks === null ? undefined : percent(row.ticks, capacity),
    });
  }
  if (other.bytes !== undefined && other.bytes < 0) delete other.bytes;
  if (other.processor !== undefined)
    other.processor = percent(Math.max(0, busy - (ticks * total) / capacity), total);
  const score = (row: Share) =>
    (row.processor ?? 0) + (current.memory ? (100 * (row.bytes ?? 0)) / current.memory.total : 0);
  rows.sort((a, b) => score(b) - score(a) || (b.bytes ?? 0) - (a.bytes ?? 0));
  return { processor, sessions: rows.slice(0, 8), other };
}

export function computerReader(
  folder: string,
  roots: () => Iterable<[number | string, string]>,
  read = counterReader(),
  disk = dataDisk,
  now = () => performance.now(),
) {
  const tracked = new Map<number, string>();
  let last = -Infinity;
  let previous: Counters | undefined;
  let since: number | undefined;
  let answer: Promise<ComputerUse> | undefined;
  let pending = false;
  async function sample(time: number, elapsed: number): Promise<ComputerUse> {
    const owners = new Map(roots());
    if (elapsed > 5000) since = undefined;
    const [current, drive] = await Promise.all([
      read(owners.size > 0 || tracked.size > 0, owners, previous),
      disk(folder).catch(() => undefined),
    ]);
    const { memory } = current;
    since = memory && memory.free < memory.total * 0.05 ? (since ?? time) : undefined;
    const result = {
      ...shares(current, previous, owners, elapsed, tracked),
      memory: filled(memory),
      disk: filled(drive),
      lowDisk: !!drive && (drive.free < 2e9 || drive.free < drive.total * 0.05),
      lowMemory: since !== undefined && time - since >= 60000,
    };
    previous = current;
    return result;
  }
  return () => {
    const time = now();
    const elapsed = time - last;
    if (answer && (pending || elapsed < 2000)) return answer;
    last = time;
    pending = true;
    answer = sample(time, elapsed).finally(() => {
      pending = false;
    });
    return answer;
  };
}

export function processRows(
  current: Counters,
  previous: Counters | undefined,
  elapsed: number,
  agents: Map<number | string, string>,
  shells: Map<number | string, string>,
  ticket: (pid: number, start: number, name: string, launch: PortLaunch) => string | undefined,
) {
  const rows = new Map<number, ComputerProcess>();
  const programs = current.processes;
  if (!programs) return;
  const hz = current.ticksPerSecond;
  for (const [pid, p] of programs) {
    if (pid <= 0) continue;
    const server = pid === process.pid;
    const monitor = pid === current.monitor;
    const root = agents.get(pid) ?? shells.get(pid);
    const launch = p.launch;
    let session = root ?? launch?.session;
    let ambiguous = agents.has(pid) && shells.has(pid);
    let parent = p.parent;
    const seen = new Set([pid]);
    while (parent > 1 && !seen.has(parent) && seen.size < 128) {
      seen.add(parent);
      const ancestor = programs.get(parent);
      if (!ancestor || ancestor.start > p.start || parent === process.pid) break;
      const owner = agents.get(parent) ?? shells.get(parent) ?? ancestor.launch?.session;
      if (owner) {
        if (session && session !== owner) ambiguous = true;
        if (launch && ancestor.launch && launch !== ancestor.launch) ambiguous = true;
        session ??= owner;
        break;
      }
      parent = ancestor.parent;
    }
    if (!server && !monitor && !session) continue;
    if (server || monitor) session = undefined;
    const id = pid + "-" + p.start;
    const kind = server
      ? "server"
      : monitor
        ? "monitor"
        : agents.has(pid)
          ? "agent"
          : shells.has(pid)
            ? "terminal"
            : "child";
    const program = p.name && /^v?\d+(?:\.\d+)+$/.test(p.name) && p.command ? p.command : p.name;
    const name = server
      ? "Whaleshark"
      : program?.replace(/\p{C}/gu, "").slice(0, 80) || "Unknown program";
    const cpuMs = hz ? Math.round((p.ticks * 1000) / hz) : undefined;
    const before = previous?.processes?.get(pid);
    const ms =
      p.measuredAt !== undefined && before?.measuredAt !== undefined
        ? p.measuredAt - before.measuredAt
        : elapsed;
    const processor =
      hz && before?.start === p.start && ms > 0 && ms <= 5000 && p.ticks >= before.ticks
        ? Math.round(((p.ticks - before.ticks) * 100000) / (ms * hz))
        : undefined;
    const row: ComputerProcess = {
      id,
      pid,
      name,
      kind,
      processor,
      cpuMs,
      bytes: p.bytes,
      readBytes: p.readBytes,
      writtenBytes: p.writtenBytes,
    };
    if (session) row.session = session;
    if (
      launch &&
      launch.session === session &&
      !ambiguous &&
      p.owned &&
      p.name &&
      pid > 1 &&
      (!root || launch.root === pid) &&
      (!root || launch.source === kind)
    ) {
      const token = ticket(pid, p.start, p.name, launch);
      if (token) row.stopToken = token;
    }
    rows.set(pid, row);
  }
  for (const row of rows.values()) {
    const p = programs.get(row.pid)!;
    const parent = rows.get(p.parent);
    if (
      parent &&
      parent !== row &&
      programs.get(parent.pid)!.start <= p.start &&
      row.kind !== "server"
    )
      row.parent = parent.id;
  }
  return [...rows.values()];
}
