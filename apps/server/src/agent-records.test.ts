import { setup } from "./sessions-test-support.ts";
import { TestJobs } from "./test-jobs.ts";
import { startTree } from "./program-tree.ts";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import {
  AgentRecords,
  endLeftoverAgents,
  prepareRecordsFolder,
  type KillFunction,
} from "./agent-records.ts";
import { agentVariable } from "./agent-programs.ts";
import { parseProcessStat, readProcess } from "./process-stat.ts";
import { withTimeout } from "./test-support.ts";
import { TestClock } from "./test-sessions.ts";

let root: string;
let folder: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-records-"));
  folder = prepareRecordsFolder(root);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const stat = (name: string, start: string) =>
  `1234 (${name}) S 1 1234 1234 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 1 0 ${start} 1000 100 18446744073709551615`;

test("state, parent, group and start time are counted after the last parenthesis of the command name", () => {
  const process = { state: "S", parent: 1, group: 1234 };
  expect(parseProcessStat(stat("node", "98765"))).toEqual({ ...process, start: "98765" });
  expect(parseProcessStat(stat("a b) S 1 (c", "4242"))).toEqual({ ...process, start: "4242" });
  expect(parseProcessStat("garbage")).toBeUndefined();
});

test("records are files of mode 0600 in a folder of mode 0700, holding the pid, group and start", () => {
  const log: string[] = [];
  const records = new AgentRecords({
    folder,
    log: (line) => log.push(line),
    readProcess: () => ({ start: "555", group: 4321 }),
  });
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  records.add(4321);
  const file = join(folder, "4321");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ pid: 4321, group: 4321, start: "555" });
  records.remove(4321);
  expect(readdirSync(folder)).toEqual([]);
  records.remove(4321);
  expect(log).toEqual([]);
});

test("a record cannot be added for a process with no start time", () => {
  const records = new AgentRecords({ folder, log: () => {}, readProcess: () => undefined });
  expect(() => records.add(99)).toThrow(/no start time/);
  expect(readdirSync(folder)).toEqual([]);
});

test("remove logs, and does not throw, when it cannot remove a record", () => {
  const log: string[] = [];
  const records = new AgentRecords({ folder, log: (line) => log.push(line) });
  writeFileSync(join(folder, "77"), "");
  chmodSync(folder, 0o500);
  try {
    records.remove(77);
  } finally {
    chmodSync(folder, 0o700);
  }
  expect(log).toHaveLength(1);
  expect(log[0]).toMatch(/^Cannot remove the record .*\/77 of an agent process: /);
});

interface World {
  processes: Map<number, { start: string; group: number }>;
  signals: [number, string][];
  alive: Set<number>;
}

function endWith(
  world: World,
  survivesTerm: (group: number) => boolean,
  log: string[] = [],
  clock = new TestClock(),
) {
  const kill: KillFunction = (pid, signal) => {
    const group = -pid;
    if (signal === 0) {
      if (!world.alive.has(group)) throw Object.assign(new Error("gone"), { code: "ESRCH" });
      return;
    }
    if (!world.alive.has(group)) throw Object.assign(new Error("gone"), { code: "ESRCH" });
    world.signals.push([pid, signal]);
    if (signal === "SIGKILL" || !survivesTerm(group)) world.alive.delete(group);
  };
  const ended = endLeftoverAgents({
    folder,
    log: (line) => log.push(line),
    readProcess: (pid) => world.processes.get(pid),
    kill,
    clock,
  });
  return { ended, clock };
}

const world = (starts: [number, string][]): World => ({
  processes: new Map(starts.map(([pid, start]) => [pid, { start, group: pid }])),
  signals: [],
  alive: new Set(starts.map(([pid]) => pid)),
});

function record(pid: number, start: string) {
  new AgentRecords({ folder, log: () => {}, readProcess: () => ({ start, group: pid }) }).add(pid);
}

test("a record whose process lives with the same start time gets SIGTERM to its group, and no SIGKILL when the group ends", async () => {
  const w = world([[300, "10"]]);
  record(300, "10");
  const log: string[] = [];
  const { ended, clock } = endWith(w, () => false, log);
  clock.advance(2000);
  await ended;
  expect(w.signals).toEqual([[-300, "SIGTERM"]]);
  expect(log).toEqual(["Ended the agent process group 300 that an earlier server left running"]);
  expect(readdirSync(folder)).toEqual([]);
});

test("what is left of the group two seconds after SIGTERM gets SIGKILL, and not before", async () => {
  const w = world([[300, "10"]]);
  record(300, "10");
  const { ended, clock } = endWith(w, () => true);
  clock.advance(1999);
  await Promise.resolve();
  expect(w.signals).toEqual([[-300, "SIGTERM"]]);
  clock.advance(1);
  await ended;
  expect(w.signals).toEqual([
    [-300, "SIGTERM"],
    [-300, "SIGKILL"],
  ]);
});

test("a record with another start time, and one whose process is gone, signal nothing and are removed", async () => {
  const w = world([[300, "11"]]);
  record(300, "10");
  record(301, "5");
  const log: string[] = [];
  const { ended } = endWith(w, () => false, log);
  await ended;
  expect(w.signals).toEqual([]);
  expect(log).toEqual([]);
  expect(readdirSync(folder)).toEqual([]);
});

test("one line is logged for each group ended, and every record is removed", async () => {
  const w = world([
    [300, "10"],
    [400, "20"],
    [500, "30"],
  ]);
  record(300, "10");
  record(400, "20");
  record(500, "99");
  writeFileSync(join(folder, "junk"), "not json");
  const log: string[] = [];
  const { ended, clock } = endWith(w, () => false, log);
  clock.advance(2000);
  await ended;
  expect(w.signals).toHaveLength(2);
  expect(w.signals).toContainEqual([-300, "SIGTERM"]);
  expect(w.signals).toContainEqual([-400, "SIGTERM"]);
  expect(log).toHaveLength(2);
  expect(log).toEqual(
    expect.arrayContaining([
      "Ended the agent process group 300 that an earlier server left running",
      "Ended the agent process group 400 that an earlier server left running",
    ]),
  );
  expect(readdirSync(folder)).toEqual([]);
});

function writeRecord(name: string, record: object, padding = 0) {
  writeFileSync(join(folder, name), JSON.stringify(record) + " ".repeat(padding));
}

async function endAll(w: World, log: string[] = []) {
  const { ended } = endWith(w, () => false, log);
  await ended;
}

test("a record whose group is not its pid is not signalled", async () => {
  const w = world([[300, "10"]]);
  w.processes.set(300, { start: "10", group: 301 });
  writeRecord("300", { pid: 300, group: 301, start: "10" });
  w.alive.add(301);
  await endAll(w);
  expect(w.signals).toEqual([]);
  expect(readdirSync(folder)).toEqual([]);
});

test("a record in a file not named after its pid is not signalled", async () => {
  const w = world([[17, "10"]]);
  writeRecord("777", { pid: 17, group: 17, start: "10" });
  await endAll(w);
  expect(w.signals).toEqual([]);
  expect(readdirSync(folder)).toEqual([]);
});

test("a record whose process has the same start time but another process group is not signalled", async () => {
  const w = world([[300, "10"]]);
  w.processes.set(300, { start: "10", group: 1 });
  record(300, "10");
  await endAll(w);
  expect(w.signals).toEqual([]);
  expect(readdirSync(folder)).toEqual([]);
});

test.each([0, 1, -5, 2.5])(
  "a record with the process and group %s is not signalled",
  async (id) => {
    const w = world([]);
    w.processes.set(id, { start: "10", group: id });
    w.alive.add(id);
    writeRecord(String(id), { pid: id, group: id, start: "10" });
    await endAll(w);
    expect(w.signals).toEqual([]);
    expect(readdirSync(folder)).toEqual([]);
  },
);

test("a record of more than 4 KiB is not acted on, and one of exactly 4 KiB is", async () => {
  const w = world([
    [300, "10"],
    [400, "20"],
  ]);
  const base = JSON.stringify({ pid: 300, group: 300, start: "10" }).length;
  writeRecord("300", { pid: 300, group: 300, start: "10" }, 4097 - base);
  writeRecord("400", { pid: 400, group: 400, start: "20" }, 4096 - base);
  const log: string[] = [];
  const { ended, clock } = endWith(w, () => false, log);
  clock.advance(2000);
  await ended;
  expect(w.signals).toEqual([[-400, "SIGTERM"]]);
  expect(readdirSync(folder)).toEqual([]);
});

test("a named pipe in the folder is removed and does not hold up the start", async () => {
  const made = spawnSync("mkfifo", [join(folder, "pipe")]);
  if (made.error !== undefined) {
    console.warn("Skipping the named pipe test: mkfifo is not on this machine");
    return;
  }
  const w = world([[300, "10"]]);
  record(300, "10");
  const { ended, clock } = endWith(w, () => false);
  clock.advance(2000);
  await withTimeout(ended, 2000, "the leftover agents to end");
  expect(w.signals).toEqual([[-300, "SIGTERM"]]);
  expect(readdirSync(folder)).toEqual([]);
});

test("a link is removed without reading what it points at, and a folder is left alone with one line logged", async () => {
  const target = join(root, "target");
  writeFileSync(target, JSON.stringify({ pid: 300, group: 300, start: "10" }));
  symlinkSync(target, join(folder, "300"));
  mkdirSync(join(folder, "sub"));
  const w = world([[300, "10"]]);
  const log: string[] = [];
  await endAll(w, log);
  expect(w.signals).toEqual([]);
  expect(readdirSync(folder)).toEqual(["sub"]);
  expect(readFileSync(target, "utf8")).toContain('"pid":300');
  expect(log).toEqual([
    `Leaving the folder ${join(folder, "sub")} in the records of agent processes alone`,
  ]);
});

test("the programs of an agent that is gone are ended by its mark, and no others", async () => {
  const program = (mark: string) =>
    spawn("sleep", ["60"], { detached: true, stdio: "ignore", env: { [agentVariable]: mark } });
  const left = program("left");
  const other = program("other");
  await Promise.all([once(left, "spawn"), once(other, "spawn")]);
  new AgentRecords({ folder, log: () => {}, readProcess: () => ({ start: "1", group: 1 }) }).add(
    2 ** 22 + 1,
    "left",
  );
  const log: string[] = [];
  const clock = new TestClock();
  const ending = endLeftoverAgents({ folder, log: (line) => log.push(line), clock });
  expect(await once(left, "exit")).toEqual([null, "SIGTERM"]);
  clock.advance(2000);
  await ending;
  expect(log).toEqual(["Ended the programs of agents that an earlier server left running (1)"]);
  expect(readProcess(other.pid as number)).toBeDefined();
  other.kill("SIGKILL");
});

test("Windows records follow a live job and ignore even matching old records at startup", async () => {
  const jobs = new TestJobs();
  const clock = new TestClock();
  const system = jobs.system(clock);
  record(100, "44");
  const log = () => {};
  const readProcess = () => {
    throw new Error("unexpected process lookup");
  };
  const records = new AgentRecords({ system, folder, log, readProcess });
  const signals: number[] = [];
  await endLeftoverAgents({
    system,
    folder,
    clock,
    log,
    readProcess,
    kill: (pid) => signals.push(pid),
  });
  expect(signals).toEqual([]);
  expect(() => records.add(100)).toThrow(/job/);
  const tree = startTree(system, system.start("C:\\agent.exe", []), {});
  await Promise.resolve();
  records.add(100, undefined, tree);
  jobs.join(100, 200, 133777888999111333n);
  jobs.exit(100);
  clock.advance(20);
  expect(records.members()).toEqual([{ pid: 200, group: 100, start: "133777888999111333" }]);
  expect(JSON.parse(readFileSync(join(folder, "100"), "utf8")).start).toBe("44");
  records.remove(100, tree);
  expect(records.members()).toEqual([]);
  tree.force();
  clock.advance(2000);
  expect(readdirSync(folder)).toEqual(["100"]);
  expect(clock.pending).toBe(0);
});

test("a replacement leader with the same PID cannot take the first job's session", async () => {
  const { sessions, clock, db } = setup();
  const starts: number[] = [];
  const owners = ["first", "second"].map((session) => {
    const jobs = new TestJobs();
    const system = jobs.system(clock);
    const tree = startTree(system, system.start("C:\\agent.exe", []), {});
    const recorder = sessions.processesFor(session, (pid) => starts.push(pid));
    recorder.add(100, undefined, tree);
    return { tree, recorder, jobs };
  });
  await Promise.resolve();
  const first = owners[0]!;
  const second = owners[1]!;
  first.jobs.join(100, 200);
  first.jobs.exit(100);
  clock.advance(20);
  expect(starts).toEqual([100, 100]);
  expect([...sessions.agentOwners()]).toEqual([
    [200, "first"],
    [100, "second"],
  ]);
  first.tree.force();
  first.recorder.remove(100, first.tree);
  expect([...sessions.agentOwners()]).toEqual([[100, "second"]]);
  second.tree.force();
  second.recorder.remove(100, second.tree);
  clock.advance(2000);
  expect([...sessions.agentOwners()]).toEqual([]);
  db.close();
});
