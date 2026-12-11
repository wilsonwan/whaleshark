import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import {
  AgentRecords,
  endLeftoverAgents,
  parseStartTime,
  prepareRecordsFolder,
  type KillFunction,
} from "./agent-records.ts";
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

test("the start time is field 22, counted after the last parenthesis of the command name", () => {
  expect(parseStartTime(stat("node", "98765"))).toBe("98765");
  expect(parseStartTime(stat("a b) S 1 (c", "4242"))).toBe("4242");
  expect(parseStartTime("garbage")).toBeUndefined();
});

test("records are files of mode 0600 in a folder of mode 0700, holding the pid, group and start", () => {
  const log: string[] = [];
  const records = new AgentRecords({
    folder,
    log: (line) => log.push(line),
    readStart: () => "555",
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
  const records = new AgentRecords({ folder, log: () => {}, readStart: () => undefined });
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
  /** The start time of each live pid. */
  starts: Map<number, string>;
  /** The groups that still hold a process, and how many signals each needs to end. */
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
    readStart: (pid) => world.starts.get(pid),
    kill,
    clock,
  });
  return { ended, clock };
}

const world = (starts: [number, string][]): World => ({
  starts: new Map(starts),
  signals: [],
  alive: new Set(starts.map(([pid]) => pid)),
});

function record(pid: number, start: string) {
  new AgentRecords({ folder, log: () => {}, readStart: () => start }).add(pid);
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
