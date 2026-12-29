import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { AgentAdapter, AgentCheck } from "../adapter.ts";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock, testAdapter } from "../test-sessions.ts";
import { UsageHistory } from "./history.ts";
import { NativeHistory } from "./native.ts";
import { usageReport } from "./report.ts";
import { usageSources } from "./sources.ts";
import { savedPlaces, saveWork, savingAgents, type SavingAgent } from "./test-saved-work.ts";

const watched = vi.hoisted(() => ({
  opened: [] as string[],
  hold: undefined as Promise<void> | undefined,
}));
vi.mock("node:fs", async (load) => {
  const fs = await load<typeof import("node:fs")>();
  const createReadStream = (...args: Parameters<typeof fs.createReadStream>) => {
    watched.opened.push(String(args[0]));
    const stream = fs.createReadStream(...args);
    const { hold } = watched;
    if (!hold) return stream;
    const read = stream._read.bind(stream);
    stream._read = (size) => void hold.then(() => stream.destroyed || read(size));
    return stream;
  };
  return { ...fs, createReadStream };
});
vi.mock("./native-db.ts", async (load) => {
  const { readDatabase } = await load<typeof import("./native-db.ts")>();
  return {
    readDatabase: (...args: Parameters<typeof readDatabase>) => {
      watched.opened.push(args[0]);
      return readDatabase(...args);
    },
  };
});

const at = Date.now() - 10_000;
let home: string;
let answers: Record<string, boolean | undefined>;
let db: ReturnType<typeof memoryDatabase>;
let history: UsageHistory;
let native: NativeHistory;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "usage-answers-"));
  answers = {};
  watched.opened = [];
  watched.hold = undefined;
  db = memoryDatabase();
  history = new UsageHistory(db, new TestClock(), () => {
    throw new Error("unexpected failure");
  });
  native = history.native = new NativeHistory(home, {}, undefined, (agent) => answers[agent]);
});
afterEach(() => {
  db.close();
  rmSync(home, { recursive: true, force: true });
});

function answer(agent: string, value: boolean | undefined) {
  answers[agent] = value;
  if (value !== true) native.forget(agent);
}
const report = async (by: "model" | "session" = "model") => {
  await native.refresh();
  return usageReport(history, {
    since: at - 1000,
    until: at + 1000,
    buckets: [at - 1000],
    by,
    offset: 0,
    scope: "all",
  });
};
const takeOpened = () => watched.opened.splice(0).map((path) => path.slice(home.length + 1));

test.each(savingAgents)(
  "%s is opened only after a yes, and forgotten after a no",
  async (agent) => {
    saveWork(home, at);
    const nothing = await report();
    expect(nothing).toMatchObject({ totals: { turns: 0 }, rows: [] });
    expect(nothing.scanning).toBeUndefined();
    answer(agent, false);
    expect(await report()).toEqual(nothing);
    expect(takeOpened()).toEqual([]);

    answer(agent, true);
    const read = await report();
    expect(read.rows).toMatchObject([{ agent }]);
    expect(takeOpened()).toEqual([savedPlaces[agent]]);

    answer(agent, false);
    expect(await report()).toEqual(nothing);
    expect(native.rows).toEqual([]);
    expect(takeOpened()).toEqual([]);

    answer(agent, true);
    expect(await report()).toEqual(read);
  },
);

test("a refused agent leaves the totals, the chart, the rows and the number of sessions", async () => {
  saveWork(home, at);
  db.exec(`INSERT INTO projects(id,name,path) VALUES ('p','Example','/example');
    INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq,agent_reference) VALUES ('s','p','codex','Test','done',1,1,1,'owned');
    INSERT INTO usage(session_id,project_id,agent,turn_seq,at,model,input,output,cache_read,cache_write) VALUES ('s','p','codex',1,${at},'own',30,20,0,0)`);
  answer("claudecode", true);
  answer("codex", true);
  const both = await report("session");
  expect(both).toMatchObject({ totals: { input: 41, turns: 3 }, rows: { length: 3 } });
  expect(both.trend?.map((entry) => entry.agent).sort()).toEqual(["claudecode", "codex"]);

  answer("codex", false);
  const left = await report("session");
  expect(left).toMatchObject({ totals: { input: 37, turns: 2 }, rows: { length: 2 } });
  expect(left.trend?.find((entry) => entry.agent === "codex")?.values).toEqual([[50, 0]]);

  answer("claudecode", false);
  expect((await report("session")).rows).toMatchObject([{ session: "s", input: 30 }]);
});

test("a conversation that went on in Whaleshark counts its earlier part only after a yes", async () => {
  saveWork(home, at, ["claudecode"]);
  history.takeOver("claudecode", "outside", at + 1);
  db.exec(`INSERT INTO projects(id,name,path) VALUES ('p','Example','/example');
    INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq,agent_reference) VALUES ('s','p','claudecode','Test','done',${at + 1},1,1,'outside');
    INSERT INTO usage(session_id,project_id,agent,turn_seq,at,model,input,output,cache_read,cache_write) VALUES ('s','p','claudecode',1,${at + 2},'m',30,20,0,0)`);
  expect((await report()).totals).toMatchObject({ input: 30, turns: 1 });
  answer("claudecode", true);
  expect((await report()).totals).toMatchObject({ input: 37, turns: 2 });
});

test("a no in the middle of a reading opens no further file and keeps nothing", async () => {
  saveWork(home, at, ["pi", "grok"]);
  const root = dirname(join(home, savedPlaces.pi));
  for (const name of ["q", "r", "s"])
    writeFileSync(join(root, name + ".jsonl"), JSON.stringify({ usage: {} }));
  answer("pi", true);
  answer("grok", true);
  let go = () => {};
  watched.hold = new Promise((resolve) => (go = resolve));
  const reading = native.refresh();
  await vi.waitFor(() => expect(watched.opened).toHaveLength(2));
  answer("pi", false);
  go();
  await reading;
  expect(takeOpened().filter((path) => path.startsWith(".pi"))).toHaveLength(1);
  expect(native.rows).toMatchObject([{ agent: "grok" }]);
  answer("pi", true);
  expect(native.rows).toMatchObject([{ agent: "grok" }]);
});

test("a search for folders reads what was not answered, but nothing of it is reported", async () => {
  saveWork(home, at, ["claudecode", "codex", "pi"]);
  answer("codex", false);
  answer("pi", true);
  const found = await vi.waitFor(async () => {
    const snapshot = await native.snapshot("folders");
    expect(snapshot.scanning).toBe(false);
    return snapshot;
  });
  expect(new Set(found.rows.map((row) => row.agent))).toEqual(new Set(["claudecode", "pi"]));
  expect(takeOpened().sort()).toEqual([savedPlaces.claudecode, savedPlaces.pi]);
  expect((await report()).rows).toMatchObject([{ agent: "pi" }]);
});

const offered = (id: string, limits: boolean): AgentAdapter => {
  const { adapter } = testAdapter(id, undefined, { limits });
  return { ...adapter, name: "Agent " + id };
};

test("usage.sources only looks whether there is something to read", async () => {
  const saved: SavingAgent[] = ["claudecode", "codex", "opencode", "pi"];
  saveWork(home, at, saved);
  mkdirSync(join(home, ".gemini/antigravity-cli/conversations"), { recursive: true });
  const states: Record<string, AgentCheck["state"]> = { claudecode: "missing", grok: "signed-out" };
  const adapters = [
    offered("grok", true),
    offered("claudecode", true),
    offered("copilot", false),
    offered("antigravity", false),
    offered("opencode", true),
    offered("codex", true),
    offered("pi", false),
    offered("own", false),
    offered("gone", true),
  ].map((adapter) => ({ ...adapter, readLimits: vi.fn() }));
  states.gone = "missing";
  const sources = await usageSources({
    adapters,
    settings: {
      agentPreferences: { codex: { off: true }, pi: { off: true } },
      usageSources: { pi: true },
      agentDetails: { grok: { name: "Reef" } },
    },
    history: native,
    check: async ({ id }) => ({ state: states[id] ?? "ready" }),
  });
  expect(sources).toEqual({
    agents: [
      { agent: "grok", name: "Reef", history: false, limits: true },
      { agent: "claudecode", name: "Agent claudecode", history: true, limits: false },
      { agent: "antigravity", name: "Agent antigravity", history: true, limits: false },
      { agent: "opencode", name: "Agent opencode", history: true, limits: true },
      { agent: "pi", name: "Agent pi", history: true, limits: false },
    ],
  });
  expect(watched.opened).toEqual([]);
  for (const adapter of adapters) expect(adapter.readLimits).not.toHaveBeenCalled();
});
