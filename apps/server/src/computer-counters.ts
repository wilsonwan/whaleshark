import type { PortLaunch, PortLaunches } from "./port-launches.ts";
import { basename } from "node:path";
import { readFile, readdir, readlink, stat as fileInfo } from "node:fs/promises";
import { cpus, freemem, totalmem } from "node:os";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { programs, type Programs } from "./program.ts";

export type Space = { total: number; free: number };

export function space(total: number, free: number): Space | undefined {
  return total > 0 &&
    free >= 0 &&
    free <= total &&
    Number.isSafeInteger(total) &&
    Number.isSafeInteger(free)
    ? { total, free }
    : undefined;
}

interface Program {
  name?: string;
  command?: string;
  measuredAt?: number;
  readBytes?: number;
  writtenBytes?: number;
  launch?: PortLaunch;
  owned?: boolean;
  parent: number;
  start: number;
  ticks: number;
  reaped?: number;
  bytes: number | undefined;
}
export interface Counters {
  cpu: { total: number; idle: number } | undefined;
  memory: ReturnType<typeof space>;
  processes: Map<number, Program> | undefined;
  unitsPerMs?: number;
  ticksPerSecond?: number;
  monitor?: number;
  speedLimit?: number;
  /** Time of the reading in the same units and epoch as process start times. */
  sampleStart?: number | undefined;
}

export function linuxProgram(stat: string, page: number | undefined): Program | undefined {
  const end = stat.lastIndexOf(")");
  if (end < 0) return;
  const fields = stat.slice(end + 2).split(" ");
  const parent = Number(fields[1]),
    start = Number(fields[19]),
    ticks = Number(fields[11]) + Number(fields[12]),
    reaped = Number(fields[13]) + Number(fields[14]);
  if (![parent, start, ticks, reaped].every((value) => Number.isSafeInteger(value) && value >= 0))
    return;
  const rss = Number(fields[21]);
  return {
    command: stat.slice(stat.indexOf("(") + 1, end),
    parent,
    start,
    ticks,
    reaped,
    bytes: page && rss >= 0 && Number.isSafeInteger(rss) ? rss * page : undefined,
  };
}

const contents = (path: string) => readFile(path, "utf8").catch(() => "");

async function linuxUnits() {
  const data = await readFile("/proc/self/auxv").catch(() => undefined);
  const width = process.arch === "arm" || process.arch === "ia32" ? 4 : 8;
  function value(key: number) {
    if (!data) return;
    for (let i = 0; i + 2 * width <= data.length; i += 2 * width)
      if (data.readUInt32LE(i) === key) return data.readUInt32LE(i + width);
    return;
  }
  // AT_PAGESZ and AT_CLKTCK in the Linux ELF auxiliary vector.
  return { page: value(6), hz: value(17) };
}

async function speedLimit() {
  const base = "/sys/devices/system/cpu/cpu0/cpufreq/";
  const [limit, maximum] = await Promise.all(
    ["scaling_max_freq", "cpuinfo_max_freq"].map(async (file) =>
      Number(await contents(base + file)),
    ),
  );
  return limit && maximum && limit > 0 && maximum > 0
    ? Math.round((100 * limit) / maximum)
    : undefined;
}

async function linuxDetails(processes: Map<number, Program>, owners: Map<number | string, string>) {
  const pending: number[] = [];
  for (const [pid, row] of processes) {
    let ancestor: Program | undefined = row;
    let id = pid;
    for (let depth = 0; ancestor && depth < 128 && ancestor.start <= row.start; depth++) {
      if (ancestor.launch || owners.has(id) || pid === process.pid) {
        pending.push(pid);
        break;
      }
      if (ancestor.parent <= 1 || ancestor.parent === process.pid) break;
      id = ancestor.parent;
      ancestor = processes.get(id);
    }
  }
  async function collect() {
    for (let pid = pending.pop(); pid !== undefined; pid = pending.pop()) {
      const row = processes.get(pid)!;
      const dir = "/proc/" + pid;
      const [exe, io, uid] = await Promise.all([
        readlink(dir + "/exe").catch(() => ""),
        contents(dir + "/io"),
        fileInfo(dir)
          .then((info) => info.uid)
          .catch(() => undefined),
      ]);
      const check = linuxProgram(await contents(dir + "/stat"), undefined);
      if (check?.start !== row.start) {
        processes.delete(pid);
        continue;
      }
      row.ticks = check.ticks;
      row.measuredAt = performance.now();
      row.owned = uid !== undefined && uid === process.getuid?.();
      row.name = basename(exe);
      const read = Number(/^read_bytes:\s+(\d+)/m.exec(io)?.[1]);
      const written = Number(/^write_bytes:\s+(\d+)/m.exec(io)?.[1]);
      if (Number.isSafeInteger(read)) row.readBytes = read;
      if (Number.isSafeInteger(written)) row.writtenBytes = written;
    }
  }
  await Promise.all(Array.from({ length: 12 }, collect));
}

async function linuxCounters(
  includeProcesses: boolean,
  owners: Map<number | string, string>,
  previous: Counters | undefined,
  launches?: PortLaunches,
): Promise<Counters> {
  const [{ page, hz }, uptime, stat, mem, names] = await Promise.all([
    linuxUnits(),
    contents("/proc/uptime"),
    contents("/proc/stat"),
    contents("/proc/meminfo"),
    includeProcesses ? readdir("/proc").catch(() => undefined) : [],
  ]);
  const times = stat.split("\n", 1)[0]?.trim().split(/\s+/).slice(1, 9).map(Number) ?? [];
  const total = times.reduce((sum, n) => sum + n, 0);
  const idle = (times[3] ?? 0) + (times[4] ?? 0);
  const memory = space(
    Number(/^MemTotal:\s+(\d+)/m.exec(mem)?.[1]) * 1024,
    Number(/^MemAvailable:\s+(\d+)/m.exec(mem)?.[1]) * 1024,
  );
  const processes = new Map<number, Program>();
  const markers = [...owners.keys()].some((key) => typeof key === "string");
  const pids = (names ?? []).filter((name) => /^\d+$/.test(name));
  async function collect() {
    for (let pid = pids.pop(); pid !== undefined; pid = pids.pop()) {
      const statLine = await contents("/proc/" + pid + "/stat");
      const row = linuxProgram(statLine, page);
      if (!row) continue;
      const id = Number(pid);
      processes.set(id, row);
      if (launches) {
        if (statLine[statLine.lastIndexOf(")") + 2] === "Z") {
          processes.delete(id);
          continue;
        }
        const dir = "/proc/" + pid;
        const launch = launches.identify(await contents(dir + "/environ"));
        if (launch) row.launch = launch;
        continue;
      }
      const before = previous?.processes?.get(id);
      if (
        !markers ||
        owners.has(id) ||
        owners.has(row.parent) ||
        (before?.start === row.start && before.parent === row.parent)
      )
        continue;
      const environment = await contents("/proc/" + pid + "/environ");
      for (const variable of environment.split("\0")) {
        const owner = owners.get(variable);
        if (owner) {
          owners.set(id, owner);
          break;
        }
      }
    }
  }
  await Promise.all(Array.from({ length: 12 }, collect));
  if (launches) await linuxDetails(processes, owners);
  return {
    ticksPerSecond: hz,
    speedLimit: launches ? await speedLimit() : undefined,
    sampleStart: hz && Number.parseFloat(uptime) * hz,
    cpu: times.length >= 4 && total > 0 && idle >= 0 ? { total, idle } : undefined,
    memory,
    processes: names ? processes : undefined,
  };
}

export function windowsPrograms(text: string) {
  const processes = new Map<number, Program>();
  for (const line of text.split(/\r?\n/)) {
    const [data, name, read, written] = line.split("|");
    const fields = data!.split(",");
    if (fields.length !== 5 || !fields.every((value) => /^\d+$/.test(value))) continue;
    const [pid, parent, start, ticks, bytes] = fields.map(Number) as [
      number,
      number,
      number,
      number,
      number,
    ];
    const row: Program = { parent, start, ticks, bytes };
    if (name) row.name = name;
    if (read && /^\d+$/.test(read) && Number.isSafeInteger(Number(read)))
      row.readBytes = Number(read);
    if (written && /^\d+$/.test(written) && Number.isSafeInteger(Number(written)))
      row.writtenBytes = Number(written);
    processes.set(pid, row);
  }
  return processes.size ? processes : undefined;
}

const script = `while ($null -ne [Console]::ReadLine()) {
Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,KernelModeTime,UserModeTime,WorkingSetSize,Name,ReadTransferCount,WriteTransferCount | ForEach-Object {
 if ($_.CreationDate -and $null -ne $_.KernelModeTime -and $null -ne $_.UserModeTime) {
 "$($_.ProcessId),$($_.ParentProcessId),$(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()),$($_.KernelModeTime + $_.UserModeTime),$($_.WorkingSetSize)|$($_.Name)|$($_.ReadTransferCount)|$($_.WriteTransferCount)"
 }
 }
 [Console]::WriteLine("end")
}`;

function windowsReader(system: Programs) {
  let worker: ReturnType<typeof start> | undefined;
  let idle: NodeJS.Timeout | undefined;
  function start() {
    let program;
    try {
      program = system.start("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        script,
      ]);
    } catch {
      return;
    }
    const child = spawn(program.command, program.args, {
      ...program.options,
      stdio: ["pipe", "pipe", "ignore"],
    });
    child.stdin.on("error", () => child.stdin.destroy());
    child.on("error", () => child.stdin.destroy());
    const lines = createInterface({ input: child.stdout });
    return { child, lines };
  }
  const read = () =>
    new Promise<string>((resolve) => {
      clearTimeout(idle);
      const active = (worker ??= start());
      if (!active) return resolve("");
      const { child, lines } = active;
      const rows: string[] = [];
      const timeout = setTimeout(stop, 4000);
      function stop() {
        worker = undefined;
        child.stdin.end();
        finish("");
      }
      function finish(answer: string) {
        clearTimeout(timeout);
        lines.off("line", receive);
        lines.off("close", stop);
        resolve(answer);
      }
      function receive(line: string) {
        if (line !== "end") {
          rows.push(line);
          return;
        }
        finish(rows.join("\n"));
        idle = setTimeout(() => {
          worker = undefined;
          child.stdin.end();
        }, 5000);
        idle.unref();
      }
      lines.on("line", receive);
      lines.once("close", stop);
      child.stdin.write("read\n");
    });
  return { read, pid: () => worker?.child.pid };
}

async function windowsCounters(read?: () => Promise<string>): Promise<Counters> {
  const cores = cpus();
  let total = 0,
    idle = 0;
  for (const { times } of cores) {
    total += times.user + times.nice + times.sys + times.irq + times.idle;
    idle += times.idle;
  }
  return {
    sampleStart: Date.now(),
    cpu: total > 0 ? { total, idle } : undefined,
    unitsPerMs: cores.length * 10000,
    ticksPerSecond: 10000000,
    memory: space(totalmem(), freemem()),
    processes: read ? windowsPrograms(await read()) : new Map(),
  };
}

export function counterReader(system = programs, launches?: PortLaunches) {
  const read = windowsReader(system);
  return async (
    includeProcesses: boolean,
    owners: Map<number | string, string>,
    previous: Counters | undefined,
  ) => {
    if (system.windows) {
      const result: Counters = await windowsCounters(includeProcesses ? read.read : undefined);
      if (launches) result.monitor = read.pid();
      return result;
    }
    return linuxCounters(includeProcesses, owners, previous, launches);
  };
}
