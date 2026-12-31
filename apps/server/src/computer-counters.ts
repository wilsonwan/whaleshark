import { readFile, readdir } from "node:fs/promises";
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

async function linuxCounters(
  includeProcesses: boolean,
  owners: Map<number | string, string>,
  previous: Counters | undefined,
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
      const row = linuxProgram(await contents("/proc/" + pid + "/stat"), page);
      if (!row) continue;
      const id = Number(pid);
      processes.set(id, row);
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
  return {
    sampleStart: hz && Number.parseFloat(uptime) * hz,
    cpu: times.length >= 4 && total > 0 && idle >= 0 ? { total, idle } : undefined,
    memory,
    processes: names ? processes : undefined,
  };
}

export function windowsPrograms(text: string) {
  const processes = new Map<number, Program>();
  for (const line of text.split(/\r?\n/)) {
    const fields = line.split(",");
    if (fields.length !== 5 || !fields.every((value) => /^\d+$/.test(value))) continue;
    const [pid, parent, start, ticks, bytes] = fields.map(Number) as [
      number,
      number,
      number,
      number,
      number,
    ];
    processes.set(pid, { parent, start, ticks, bytes });
  }
  return processes.size ? processes : undefined;
}

const script = `while ($null -ne [Console]::ReadLine()) {
Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,KernelModeTime,UserModeTime,WorkingSetSize | ForEach-Object {
 if ($_.CreationDate -and $null -ne $_.KernelModeTime -and $null -ne $_.UserModeTime) {
 "$($_.ProcessId),$($_.ParentProcessId),$(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()),$($_.KernelModeTime + $_.UserModeTime),$($_.WorkingSetSize)"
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
  return () =>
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
    memory: space(totalmem(), freemem()),
    processes: read ? windowsPrograms(await read()) : new Map(),
  };
}

export function counterReader(system = programs) {
  const read = windowsReader(system);
  return async (
    includeProcesses: boolean,
    owners: Map<number | string, string>,
    previous: Counters | undefined,
  ) => {
    if (system.windows) return windowsCounters(includeProcesses ? read : undefined);
    return linuxCounters(includeProcesses, owners, previous);
  };
}
