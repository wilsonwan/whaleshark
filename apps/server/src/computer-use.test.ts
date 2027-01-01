import { MethodError } from "./method-error.ts";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test, expect, vi } from "vite-plus/test";
import { processHandlers } from "./computer-processes.ts";
import { PortLaunches } from "./port-launches.ts";
import { computerReader, processRows } from "./computer-use.ts";
import { linuxProgram, windowsPrograms, space, type Counters } from "./computer-counters.ts";

function setup() {
  let at = 0;
  const current: Counters = {
    memory: space(1000, 40),
    cpu: { total: 100, idle: 50 },
    processes: new Map(),
  };
  const owners = new Map<number, string>();
  const read = vi.fn(async () => current);
  const disk = vi.fn(async () => space(40e9, 2e9));
  const sample = computerReader(
    "data",
    () => owners,
    async () => structuredClone(await read()),
    disk,
    () => at,
  );
  return {
    sample,
    current,
    owners,
    read,
    disk,
    advance: (ms = 2000) => {
      at += ms;
      return sample();
    },
  };
}
test("only requests sample, sharing the reading for two seconds and resetting after a gap", async () => {
  const { sample, read, advance } = setup();
  expect(read).not.toHaveBeenCalled();
  const first = sample();
  expect(sample()).toBe(first);
  expect((await first).processor).toBeUndefined();
  await advance(1999);
  expect(read).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(read).toHaveBeenCalledTimes(2);
  for (let i = 0; i < 28; i++) expect((await advance()).lowMemory).toBe(false);
  expect((await advance()).lowMemory).toBe(true);
  expect((await advance(6000)).lowMemory).toBe(false);
});
test("either disk threshold is strict and unreadable values stay absent", async () => {
  const { sample, advance, disk, current } = setup();
  expect((await sample()).lowDisk).toBe(false);
  expect(disk).toHaveBeenCalledWith("data");
  disk
    .mockResolvedValueOnce(space(10e9, 1.9e9))
    .mockResolvedValueOnce(space(100e9, 4e9))
    .mockRejectedValueOnce(new Error());
  expect((await advance()).lowDisk).toBe(true);
  expect((await advance()).lowDisk).toBe(true);
  current.memory = undefined;
  current.cpu = undefined;
  expect(JSON.parse(JSON.stringify(await advance()))).toEqual({
    lowDisk: false,
    lowMemory: false,
    sessions: [],
    other: {},
  });
});
test("agents, shells and their children count once, apart from other work", async () => {
  const { sample, current, owners, advance } = setup();
  owners.set(2, "one").set(3, "one").set(4, "one");
  current.processes = windowsPrograms(
    "2,1,1,0,5\n3,1,2,0,10\n4,3,3,0,15\n5,4,4,0,20\n6,5,5,0,50\n7,1,1,0,10\nunknown",
  );
  await sample();
  current.cpu = { total: 200, idle: 100 };
  for (const row of current.processes!.values()) row.ticks = 5;
  expect(await advance()).toMatchObject({
    processor: 50,
    memory: 96,
    sessions: [{ session: "one", processor: 25, bytes: 100 }],
    other: { processor: 25, bytes: 860 },
  });
});
test("the eight largest are shown and the ninth stays out of everything else", async () => {
  const { sample, current, owners } = setup();
  for (let i = 2; i <= 10; i++) {
    owners.set(i, String(i));
    current.processes!.set(i, { parent: 1, start: 1, ticks: 0, bytes: i });
  }
  const result = await sample();
  expect(result.sessions.map((row) => row.session)).toEqual([
    "10",
    "9",
    "8",
    "7",
    "6",
    "5",
    "4",
    "3",
  ]);
  expect(result.other.bytes).toBe(906);
});
test("Linux reads past parentheses and skips missing counters", () => {
  const stat = "8 (a ) b) S 2 0 0 0 0 0 0 0 0 0 3 4 0 0 0 0 0 0 88 0 6";
  expect(linuxProgram(stat, 4096)).toEqual({
    command: "a ) b",
    parent: 2,
    start: 88,
    ticks: 7,
    reaped: 0,
    bytes: 24576,
  });
  expect(linuxProgram(stat, undefined)?.bytes).toBeUndefined();
  expect(linuxProgram("", 4096)).toBeUndefined();
});

test("a child keeps its session when its parent exits, but a reused process number does not", async () => {
  const { sample, current, owners, advance } = setup();
  owners.set(2, "one");
  current.processes = windowsPrograms("2,1,1,0,5\n3,2,2,0,10");
  await sample();
  owners.clear();
  current.processes = windowsPrograms("3,1,2,5,10\n4,3,3,1,20");
  expect((await advance(6000)).sessions).toMatchObject([{ session: "one", bytes: 30 }]);
  current.processes = windowsPrograms("3,1,7,9,10");
  expect((await advance()).sessions).toEqual([]);
});

test("one normal memory reading starts the minute over", async () => {
  const { sample, current, advance } = setup();
  await sample();
  for (let i = 0; i < 29; i++) await advance();
  current.memory = space(1000, 50);
  expect((await advance()).lowMemory).toBe(false);
  current.memory = space(1000, 49);
  expect((await advance()).lowMemory).toBe(false);
});

test("a command born between readings contributes its full processor time", async () => {
  const { sample, current, owners, advance } = setup();
  owners.set(2, "one");
  current.processes = windowsPrograms("2,1,1,0,5");
  current.sampleStart = 10;
  await sample();
  current.cpu = { total: 200, idle: 100 };
  current.processes = windowsPrograms("2,1,1,0,5\n3,2,15,40,10");
  expect(await advance()).toMatchObject({
    sessions: [{ processor: 40 }],
    other: { processor: 10 },
  });
  current.cpu = { total: 300, idle: 150 };
  current.processes = windowsPrograms("2,1,1,0,5\n4,2,6,100,10");
  const reading = await advance();
  expect(reading.sessions[0]?.processor).toBeUndefined();
  expect(reading.other.processor).toBeUndefined();
});

function program(parent: number, start: number, ticks: number, reaped = 0) {
  return linuxProgram(
    `8 (task) S ${parent} 0 0 0 0 0 0 0 0 0 ${ticks} 0 ${reaped} 0 0 0 0 0 ${start} 0 1`,
    1,
  )!;
}

test("a shell counts a command that starts and finishes between readings", async () => {
  const { sample, current, owners, advance } = setup();
  owners.set(2, "one");
  current.processes!.set(2, program(1, 1, 5, 100));
  await sample();
  current.cpu = { total: 200, idle: 100 };
  current.processes!.set(2, program(1, 1, 7, 130));
  expect(await advance()).toMatchObject({
    sessions: [{ processor: 32 }],
    other: { processor: 18 },
  });
});

test("a shell does not count a finished child's earlier ticks twice", async () => {
  const { sample, current, owners, advance } = setup();
  owners.set(2, "one");
  current.processes!.set(2, program(1, 1, 5));
  current.processes!.set(3, program(2, 2, 15, 5));
  await sample();
  current.cpu = { total: 200, idle: 100 };
  current.processes!.set(3, program(2, 2, 25, 5));
  expect((await advance()).sessions[0]?.processor).toBe(10);
  current.cpu = { total: 300, idle: 150 };
  current.processes!.delete(3);
  current.processes!.set(2, program(1, 1, 5, 45));
  expect(await advance()).toMatchObject({
    sessions: [{ processor: 15 }],
    other: { processor: 35 },
  });
});

test("unavailable Windows process counters leave the machine totals but no shares", async () => {
  const { sample, current, owners, advance } = setup();
  owners.set(2, "one");
  current.processes = windowsPrograms("2,1,1,0,5");
  await sample();
  current.cpu = { total: 200, idle: 100 };
  current.processes = windowsPrograms("");
  expect(await advance()).toMatchObject({ processor: 50, memory: 96, sessions: [] });
  expect((await sample()).other).toEqual({});
});

test("Windows process time uses 100 ns ticks across all four cores", async () => {
  const { sample, current, owners, advance } = setup();
  owners.set(2, "one");
  current.unitsPerMs = 4 * 10000;
  current.processes = windowsPrograms("2,1,1,5000000,5");
  await sample();
  current.cpu = { total: 10100, idle: 4050 };
  current.processes = windowsPrograms("2,1,1,30000000,5");
  expect(await advance(2500)).toMatchObject({
    processor: 60,
    sessions: [{ processor: 25 }],
    other: { processor: 35 },
  });
});

test("the first reading finds already reparented agent and terminal descendants", async () => {
  const owners = new Map<string | number, string>();
  const children: number[] = [];
  try {
    for (const name of ["WHALESHARK_AGENT", "WHALESHARK_TERMINAL"]) {
      const mark = randomUUID();
      owners.set(name + "=" + mark, name);
      const pid = Number(
        execFileSync("/bin/sh", ["-c", "sleep 60 </dev/null >/dev/null 2>&1 & echo $!"], {
          env: { PATH: "/usr/bin:/bin", [name]: mark },
          encoding: "utf8",
        }),
      );
      children.push(pid);
    }
    const sample = computerReader(".", () => owners);
    expect((await sample()).sessions.map((row) => row.session).sort()).toEqual([
      "WHALESHARK_AGENT",
      "WHALESHARK_TERMINAL",
    ]);
  } finally {
    for (const pid of children) process.kill(pid);
  }
});

test("process samples count every branch once and separate missing counters, gaps and reused PIDs", () => {
  const agents = new Map<number | string, string>();
  const shells = new Map<number | string, string>([[20, "terminal"]]);
  const current: Counters = {
    cpu: undefined,
    memory: undefined,
    ticksPerSecond: 100,
    processes: new Map(),
  };
  for (let i = 2; i < 12; i++) {
    agents.set(i, "session-" + i);
    current.processes!.set(i, program(1, 1, 0));
  }
  current.processes!.set(20, program(1, 1, 0));
  current.processes!.set(21, program(20, 2, 40));
  current.processes!.set(22, program(1, 3, 10));
  const read = (previous?: Counters, elapsed = 1000) =>
    processRows(current, previous, elapsed, agents, shells, () => undefined)!;
  const first = read();
  expect(first).toHaveLength(12);
  const child = first.find((r) => r.pid === 21)!;
  expect(child).toMatchObject({
    session: "terminal",
    kind: "child",
    parent: first.find((r) => r.pid === 20)!.id,
  });
  expect(child.processor).toBeUndefined();
  expect(child.readBytes).toBeUndefined();
  const before = structuredClone(current);
  current.processes!.set(21, program(20, 2, 180));
  expect(read(before).find((r) => r.pid === 21)).toMatchObject({ cpuMs: 1800, processor: 140 });
  expect(read(before, 6000).find((r) => r.pid === 21)?.processor).toBeUndefined();
  before.processes!.get(21)!.measuredAt = 150;
  current.processes!.get(21)!.measuredAt = 1150;
  expect(read(before, 800).find((r) => r.pid === 21)?.processor).toBe(140);
  current.processes!.set(21, program(20, 4, 300));
  const reused = read(before).find((r) => r.pid === 21)!;
  expect(reused.id).not.toBe(child.id);
  expect(reused.processor).toBeUndefined();
});

test("concurrent process requests share a reading and never start a collector", async () => {
  const read = vi.fn(async () => ({ memory: undefined, cpu: undefined, processes: new Map() }));
  const handlers = processHandlers({
    read,
    agents: () => [],
    shells: () => [],
    windows: true,
    launches: new PortLaunches(),
    checkControl: () => {},
  });
  const call = viewer();
  const sample = () => handlers["computer.processes"]({}, call);
  expect(read).not.toHaveBeenCalled();
  const first = sample();
  expect(sample()).toBe(first);
  expect((await first).processes).toEqual([]);
  expect(read).toHaveBeenCalledTimes(1);
  await sample();
  expect(read).toHaveBeenCalledTimes(2);
  expect(() => handlers["computer.processes"]({}, { transfers: call.transfers })).toThrow("Update");
});

test.runIf(process.platform === "linux")(
  "only a distinct, permitted launch gets a token and the server checks it afresh",
  async () => {
    const pid = 12345678;
    const launches = new PortLaunches();
    launches.agent("one", pid, "first");
    const launch = launches.identify("WHALESHARK_AGENT=first")!;
    const task = { ...program(1, 20, 1), name: "builder", owned: true, launch };
    const counters: Counters = {
      memory: undefined,
      cpu: undefined,
      processes: new Map([[pid, task]]),
    };
    let allowed = true;
    const options = {
      agents: () => new Map([[pid, "one"]]),
      shells: () => [],
      windows: false,
      launches,
      read: async () => counters,
      checkControl: () => {
        if (!allowed) throw new MethodError("not_allowed", "No control");
      },
    };
    const handler = processHandlers(options);
    const call = viewer();
    const sample = async () => (await handler["computer.processes"]({}, call)).processes[0]!;
    const row = await sample();
    expect(row.stopToken).toEqual(expect.any(String));
    expect(JSON.stringify(row)).not.toContain("first");
    const request = { session: "one", stopToken: row.stopToken!, action: "interrupt" as const };
    await expect(processHandlers(options)["computer.stopProcess"](request, call)).rejects.toThrow(
      /changed/,
    );
    task.start++;
    await expect(handler["computer.stopProcess"](request, call)).rejects.toThrow(/changed/);
    task.start--;
    allowed = false;
    expect((await sample()).stopToken).toBeUndefined();
    await expect(handler["computer.stopProcess"](request, call)).rejects.toThrow("No control");
    allowed = true;
    task.owned = false;
    expect((await sample()).stopToken).toBeUndefined();
    task.owned = true;
    task.name = "whaleshark";
    expect((await sample()).stopToken).toBeUndefined();
    task.name = "builder";
    const ambiguous = processHandlers({ ...options, shells: () => new Map([[pid, "two"]]) });
    expect(
      (await ambiguous["computer.processes"]({}, call)).processes[0]!.stopToken,
    ).toBeUndefined();
  },
);

test("Windows preserves process names and IO counts and identifies the measuring helper", () => {
  const current: Counters = {
    memory: undefined,
    cpu: undefined,
    monitor: 56789,
    ticksPerSecond: 10000000,
    processes: windowsPrograms("56789,1,1,20000,5|meter.exe|0|1\n56790,1,2,30000,6|test.exe|3|4"),
  };
  const rows = processRows(
    current,
    undefined,
    0,
    new Map([[56790, "one"]]),
    new Map(),
    () => undefined,
  );
  expect(rows).toMatchObject([
    { kind: "monitor", name: "meter.exe", readBytes: 0, writtenBytes: 1 },
    { kind: "agent", name: "test.exe", cpuMs: 3, readBytes: 3, writtenBytes: 4 },
  ]);
});

test("a versioned executable displays its Linux command and keeps the executable for stop checks", () => {
  const pid = 12345678;
  const launches = new PortLaunches();
  launches.agent("one", pid, "first");
  const launch = launches.identify("WHALESHARK_AGENT=first")!;
  const stat = "12345678 (builder) S 2 0 0 0 0 0 0 0 0 0 3 4 0 0 0 0 0 0 88 0 6";
  const task = { ...linuxProgram(stat, 4096)!, name: "2.1.358", owned: true, launch };
  const ticket = vi.fn(() => "token");
  const rows = processRows(
    { memory: undefined, cpu: undefined, processes: new Map([[pid, task]]) },
    undefined,
    0,
    new Map([[pid, "one"]]),
    new Map(),
    ticket,
  );
  expect(rows).toMatchObject([{ name: "builder", stopToken: "token" }]);
  expect(ticket).toHaveBeenCalledWith(pid, 88, "2.1.358", launch);
});

function viewer() {
  return {
    features: ["computer-processes"],
    transfers: { open: () => false, close() {}, write() {}, unsentBytes: () => 0 },
  };
}

test("staggered viewers use their own intervals measured when the scan completes", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  let ticks = 0;
  let delay = 200;
  const read = vi.fn(async () => {
    vi.advanceTimersByTime(delay);
    return {
      memory: undefined,
      cpu: undefined,
      ticksPerSecond: 100,
      processes: new Map([[process.pid, program(1, 1, ticks)]]),
    };
  });
  const handlers = processHandlers({
    read,
    agents: () => [],
    shells: () => [],
    windows: true,
    launches: new PortLaunches(),
    checkControl: () => {},
  });
  const desktop = viewer();
  const phone = viewer();
  const sample = (call: ReturnType<typeof viewer>) => handlers["computer.processes"]({}, call);
  const first = await sample(desktop);
  ticks = 2;
  delay = 100;
  const second = await sample(phone);
  vi.advanceTimersByTime(700);
  ticks = 80;
  delay = 200;
  const next = await sample(desktop);
  vi.advanceTimersByTime(50);
  ticks = 90;
  delay = 50;
  const other = await sample(phone);
  expect([next.processes[0]?.processor, other.processes[0]?.processor]).toEqual([80, 88]);
  expect(second.processes[0]?.processor).toBeUndefined();
  expect(next.sampledAt - first.sampledAt).toBe(1000);
  expect(other.sampledAt - second.sampledAt).toBe(1000);
  await Promise.all([sample(desktop), sample(phone)]);
  expect(read).toHaveBeenCalledTimes(5);
});
