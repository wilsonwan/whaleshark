import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { errorCode, type Result } from "@whaleshark/protocol";
import { blocker, type Merge } from "./cleanup-check.ts";
import { MethodError } from "./method-error.ts";
import { SessionStore } from "./session-store.ts";
import { memoryDatabase } from "./test-connection.ts";
import { Terminals } from "./terminals/terminals.ts";
import { dataDir, home, folder, root, useSessionServers } from "./test-session-server.ts";
import { TestClock } from "./test-sessions.ts";
import { WorktreeCleanup } from "./worktree-cleanup.ts";
import type { WorktreeCheck } from "./worktrees.ts";

useSessionServers();
const minute = 60_000;
const day = 1440 * minute;
const tip = "a".repeat(40);
const git: Merge = { kind: "git", ref: "refs/remotes/origin/main" };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
function gate() {
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, wait };
}

function clean(): WorktreeCheck {
  const empty = { count: 0, paths: [] };
  return {
    changed: empty,
    untracked: empty,
    ignoredChanged: empty,
    branch: { name: "topic", delete: true, tip },
    head: tip,
    operation: null,
    locked: null,
    submodules: false,
    unpushed: { count: 0, more: false, commits: [] },
    present: true,
    fingerprint: "f".repeat(64),
  };
}

type Options = ConstructorParameters<typeof WorktreeCleanup>[0];
function setup(n = 1, enabled = false) {
  const clock = new TestClock();
  const settings = { worktreeIdleDays: 14, worktreeSweep: enabled };
  const db = memoryDatabase();
  const store = new SessionStore(db);
  db.prepare("INSERT INTO projects(id,name,path) VALUES ('p','Project',?)").run(folder);
  const ids = Array.from({ length: n }, (_, i) => String(i + 1));
  for (const id of [...ids].reverse()) {
    const path = join(root, id);
    db.prepare(
      "INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq) VALUES (?,'p','fake','','idle',1,1,0)",
    ).run(id);
    store.insertWorktree({
      id,
      session: id,
      project: "p",
      repository: join(folder, ".git"),
      folder: path,
      sessionFolder: path,
      branch: id,
      base: { kind: "current" },
      baseCommit: "b".repeat(40),
      state: "ready",
      created: Number(id),
      removed: null,
      lastTurnEnd: null,
    });
    store.attachWorktree(id, id);
  }
  const read: Options["sessions"]["read"] = ({ sessions }) => ({
    seq: 1,
    epoch: "test",
    missing: [],
    sessions: sessions.map((id) => {
      const row = store.session(id)!;
      return {
        id,
        kind: "session",
        seq: 1,
        data: {
          project: "p",
          agent: "fake",
          title: "",
          state: row.state,
          created: 1,
          lastActivity: row.lastActivity,
          worktree: row.worktree && { branch: id, state: row.worktree.state },
        },
      };
    }),
  });
  const notices = vi.fn();
  const logs: string[] = [];
  const check = vi.fn<Options["worktrees"]["check"]>(async () => clean());
  const merged = vi.fn<Options["checks"]["merged"]>(async () => ({ tip, evidence: git }));
  const removed = vi.fn<Options["sessionWorktrees"]["removeChecked"]>(
    async (_session, _id, options) => {
      const check = clean();
      if (!(await options.cleanup!.confirm(check)) || !options.cleanup!.ready())
        return { removed: false, check };
      return { removed: true, branchDeleted: true, folderLeft: false };
    },
  );
  const refresh = vi.fn<Options["pullRequests"]["refresh"]>();
  const options: Options = {
    clock,
    store,
    sessions: { read, addNotice: notices, pullRequest: () => undefined },
    terminals: {
      opening: () => false,
      list: () => [],
      settleSession: async () => {},
      isSetup: () => false,
    },
    setups: { running: () => false, attempts: () => [] },
    programsOf: () => [],
    sessionWorktrees: { starting: () => false, removeChecked: removed },
    worktrees: { check },
    checks: { merged, inspect: async (_row, check) => blocker(check) },
    pullRequests: { refresh },
    settings: () => settings,
    log: (line) => logs.push(line),
    fail: (error) => {
      throw error;
    },
  };
  const cleanup = new WorktreeCleanup(options);
  cleanup.start();
  const toggle = (on: boolean) => {
    settings.worktreeSweep = on;
    cleanup.settingsChanged();
  };
  const batch = (plan: string, remove = ids, deleteBranches: string[] = []) =>
    cleanup.cleanUp({ plan, remove, deleteBranches });
  return {
    cleanup,
    clock,
    ids,
    options,
    settings,
    db,
    store,
    logs,
    notices,
    check,
    merged,
    removed,
    refresh,
    toggle,
    batch,
  };
}

test("a hundred checks, four at a time, shared by both clients with bounded skips in activity order", async () => {
  const { cleanup, check, ids } = setup(603);
  let active = 0,
    peak = 0;
  check.mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    await tick();
    active--;
    return clean();
  });
  const first = cleanup.plan();
  expect(cleanup.plan()).toBe(first);
  const result = await first;
  expect(peak).toBe(4);
  expect(check).toHaveBeenCalledTimes(100);
  expect(result.proposed.map((item) => item.session)).toEqual(ids.slice(0, 100));
  expect(result.skippedCount).toBe(503);
  expect(result.skipped.map((item) => item.session)).toEqual(ids.slice(100, 600));
  expect(new Set(result.skipped.map((item) => item.reason))).toEqual(new Set(["not_checked"]));
});

test("plans expire, the fifth evicts the oldest, and validation precedes the single claim", async () => {
  const { cleanup, batch, clock, removed } = setup();
  const plans: string[] = [];
  for (let i = 0; i < 5; i++) plans.push((await cleanup.plan()).plan);
  const invalid = { code: "invalid_params", message: "Make the cleanup plan again" };
  for (const id of ["unknown", plans[0]!]) await expect(batch(id)).rejects.toMatchObject(invalid);
  const id = plans[1]!;
  for (const [remove, drop] of [
    [["1", "1"], []],
    [["1", "2"], []],
    [["1"], ["1"]],
    [["1"], ["2"]],
    [["1"], ["1", "1"]],
  ] as const) {
    await expect(batch(id, [...remove], [...drop])).rejects.toMatchObject(invalid);
  }
  expect(removed).not.toHaveBeenCalled();
  clock.advance(10 * minute);
  const first = batch(id);
  await expect(batch(id)).rejects.toMatchObject(invalid);
  expect((await first).results[0]?.outcome).toBe("removed");
  clock.advance(1);
  const expired = expect(batch(plans[4]!)).rejects.toMatchObject(invalid);
  expect(clock.pending).toBe(0);
  await expired;
  expect(removed).toHaveBeenCalledTimes(1);
});

test("the newest of the three times controls idleness at both settings limits", async () => {
  const { cleanup, clock, settings, db, merged } = setup(3);
  merged.mockResolvedValue(undefined);
  settings.worktreeIdleDays = 1;
  const now = clock.now();
  db.prepare("UPDATE worktrees SET created=? WHERE id='1'").run(now);
  db.prepare("UPDATE worktrees SET last_turn_end=? WHERE id='2'").run(now - 1);
  db.prepare("UPDATE sessions SET last_activity=? WHERE id='3'").run(now - 2);
  clock.advance(day);
  expect((await cleanup.plan()).proposed.map((p) => p.session)).toEqual(["3", "2"]);
  settings.worktreeIdleDays = 365;
  clock.jump(364 * day - 2);
  expect((await cleanup.plan()).proposed).toEqual([]);
  clock.advance(3);
  expect((await cleanup.plan()).proposed.map((p) => p.evidence)).toEqual([
    { lastUsed: now - 2 },
    { lastUsed: now - 1 },
    { lastUsed: now },
  ]);
});

test("working, held, needs-you, starting, recent and adopting or opening terminals precede Git", async () => {
  const { cleanup, db, options, clock, merged } = setup(7);
  db.exec(
    "UPDATE sessions SET state='working' WHERE id='1'; UPDATE sessions SET state='needs-you' WHERE id='2'",
  );
  const read = options.sessions.read;
  options.sessions.read = (params) => {
    const result = read(params);
    const row = result.sessions[0]!;
    if (row.id === "3") {
      row.data.state = "working";
      row.data.hold = { reason: "testing", until: clock.now() + minute };
    }
    return result;
  };
  options.sessionWorktrees.starting = (id) => id === "4";
  db.prepare("UPDATE worktrees SET created=? WHERE id='5'").run(clock.now() - 59 * minute);
  const adoption = gate();
  let adopted = false;
  options.terminals.settleSession = async () => {
    await adoption.wait;
    adopted = true;
  };
  options.terminals.opening = (id) => id === "6";
  options.terminals.list = (target) =>
    adopted && target?.session === "7" ? [{} as Result<"terminals.list">["terminals"][number]] : [];
  const plan = cleanup.plan();
  await tick();
  adoption.release();
  expect((await plan).skipped.map((s) => s.reason)).toEqual([
    "working",
    "working",
    "working",
    "starting",
    "terminal",
    "terminal",
    "recent",
  ]);
  expect(merged).not.toHaveBeenCalled();
});

test("a sweep logs one refusal when a terminal starts opening during settlement", async () => {
  const { clock, options, logs, toggle, removed, notices } = setup();
  let settlements = 0;
  options.terminals.settleSession = async () => {
    settlements++;
  };
  options.terminals.opening = () => settlements === 2;
  toggle(true);
  clock.advance(minute);
  await tick();
  expect(logs.filter((line) => line.includes("session_busy"))).toHaveLength(1);
  expect(logs).toContain("Automatic worktree cleanup removed 0, changed 0, failed 1");
  expect(removed).not.toHaveBeenCalled();
  expect(notices).not.toHaveBeenCalled();
});

test("an opening terminal during removal refuses it without waiting inside the guard", async () => {
  const { cleanup, batch, options, removed } = setup();
  const { plan } = await cleanup.plan();
  const wait = gate();
  removed.mockImplementationOnce(async (_session, _id, optionsForRemoval) => {
    options.terminals.opening = () => true;
    options.terminals.settleSession = () => wait.wait;
    optionsForRemoval.cleanup!.ready();
    throw new Error("removal should be refused");
  });
  expect((await batch(plan)).results).toMatchObject([{ outcome: "refused", code: "session_busy" }]);
  wait.release();
});

test("each count without a sample, operation, lock, submodule and mismatch blocks cleanup", async () => {
  const { cleanup, check } = setup(10);
  const changes = { count: 1, paths: [] };
  for (const fields of [
    { changed: changes },
    { untracked: changes },
    { ignoredChanged: changes },
    { operation: "rebase" as const },
    { locked: { reason: "" } },
    { submodules: true },
    { head: null },
    { branch: { name: "other", tip: null, delete: false } },
    { branch: { name: "topic", tip, delete: false } },
  ]) {
    check.mockResolvedValueOnce({ ...clean(), ...fields });
  }
  check.mockRejectedValueOnce(new MethodError(errorCode.gitFailed, "error: " + "😀".repeat(300)));
  const result = await cleanup.plan();
  expect(result.proposed).toHaveLength(0);
  expect(result.skipped.map((s) => s.reason)).toEqual([
    "changes",
    "changes",
    "changes",
    "operation",
    "locked",
    "submodules",
    "not_on_branch",
    "not_on_branch",
    "check_failed",
    "check_failed",
  ]);
  expect(Array.from(result.skipped.at(-1)!.message)).toHaveLength(200);
});

test("the plan stops while a check uses the remaining budget and ignores its late result", async () => {
  const { cleanup, clock, check, merged } = setup(5);
  const held = gate();
  merged.mockImplementationOnce(async () => {
    clock.advance(299_000);
    return { tip, evidence: git };
  });
  check.mockImplementation(async (_project, _record, window) => {
    expect(window!.end - clock.now()).toBe(1000);
    await held.wait;
    return clean();
  });
  const plan = cleanup.plan();
  await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(4));
  clock.advance(1000);
  const result = await plan;
  expect(result.skipped.map((s) => s.reason)).toEqual(Array(5).fill("not_checked"));
  held.release();
  await tick();
  expect(result.proposed).toEqual([]);
  expect(check).toHaveBeenCalledTimes(4);
});

test("570 seconds includes queueing, caps each attempt and leaves later rows unstarted", async () => {
  const { cleanup, clock, batch, removed, options } = setup(10);
  const plan = await cleanup.plan();
  const blocked = gate();
  let starts = 0;
  options.terminals.settleSession = () => {
    starts++;
    return blocked.wait;
  };
  let finished = false;
  const run = batch(plan.plan).finally(() => {
    finished = true;
  });
  await tick();
  expect(starts).toBe(4);
  clock.advance(299_999);
  await tick();
  expect(starts).toBe(4);
  clock.advance(1);
  await tick();
  expect(starts).toBe(8);
  clock.advance(269_999);
  await tick();
  expect(finished).toBe(false);
  clock.advance(1);
  await tick();
  expect(finished).toBe(true);
  const { results } = await run;
  expect(results.slice(0, 8)).toMatchObject(
    Array(8).fill({ outcome: "refused", code: "timed_out" }),
  );
  expect(results.slice(8).map((r) => r.outcome)).toEqual(["not_started", "not_started"]);
  blocked.release();
  await tick();
  expect(removed).not.toHaveBeenCalled();
});

test("a sweep holds both calls, which time out independently without overlapping it", async () => {
  const { cleanup, clock, batch, merged, removed, toggle } = setup();
  const plan = await cleanup.plan();
  const held = gate();
  merged.mockImplementationOnce(async () => {
    await held.wait;
    return { tip, evidence: git };
  });
  toggle(true);
  clock.advance(minute);
  await tick();
  const waiting = cleanup.plan();
  const removing = batch(plan.plan);
  clock.advance(300_000);
  await expect(waiting).rejects.toMatchObject({ code: "timed_out" });
  clock.advance(270_000);
  expect((await removing).results).toEqual([{ session: "1", outcome: "not_started" }]);
  expect(removed).not.toHaveBeenCalled();
  await cleanup.close();
  held.release();
  await tick();
  expect(removed).not.toHaveBeenCalled();
  expect(clock.pending).toBe(0);
});

test("a claimed plan can expire waiting for the sweep", async () => {
  const { cleanup, clock, batch, merged, toggle } = setup();
  const plan = await cleanup.plan();
  const held = gate();
  merged.mockImplementationOnce(async () => {
    await held.wait;
    return undefined;
  });
  clock.advance(8 * minute);
  toggle(true);
  clock.advance(minute);
  await tick();
  const running = batch(plan.plan);
  clock.advance(minute + 1);
  held.release();
  await expect(running).rejects.toMatchObject({ code: "invalid_params" });
  await cleanup.close();
});

test("startup, daily and wake timers never replay missed sweeps and close permanently", async () => {
  const { cleanup, clock, removed, notices, refresh, toggle } = setup(1, true);
  clock.advance(10 * minute - 1);
  await tick();
  expect(removed).not.toHaveBeenCalled();
  clock.advance(1);
  await tick();
  expect(removed).toHaveBeenCalledTimes(1);
  clock.advance(day - 1);
  await tick();
  expect(removed).toHaveBeenCalledTimes(1);
  clock.advance(1);
  await tick();
  expect(removed).toHaveBeenCalledTimes(2);
  clock.jump(5 * day);
  clock.advance(minute);
  await tick();
  expect(notices).toHaveBeenCalledTimes(3);
  expect(refresh).not.toHaveBeenCalled();
  toggle(false);
  expect(clock.pending).toBe(0);
  await cleanup.close();
  toggle(true);
  expect(clock.pending).toBe(0);
});

test("only fifty removals, serially and oldest first, with no forge refresh", async () => {
  const { cleanup, clock, removed, notices, refresh, toggle, ids } = setup(52);
  clock.advance(2 * day);
  expect(clock.pending).toBe(0);
  toggle(true);
  clock.advance(minute);
  await tick();
  expect(removed.mock.calls.map(([session]) => session)).toEqual(ids.slice(0, 50));
  expect(removed.mock.calls.every(([, , o]) => !o.deleteUnpushed)).toBe(true);
  expect(notices).toHaveBeenCalledTimes(50);
  expect(refresh).not.toHaveBeenCalled();
  await cleanup.close();
});

test("an interrupted sweep stops at thirty minutes and turning off stops between attempts", async () => {
  const { cleanup, clock, check, removed, toggle } = setup(3);
  const held = gate();
  check.mockImplementationOnce(async () => {
    await held.wait;
    return clean();
  });
  toggle(true);
  clock.advance(minute);
  await tick();
  toggle(false);
  held.release();
  await tick();
  expect(removed).not.toHaveBeenCalled();
  toggle(true);
  removed.mockImplementationOnce(async () => {
    toggle(false);
    return { removed: true, branchDeleted: false, folderLeft: false };
  });
  clock.advance(minute);
  await tick();
  expect(removed).toHaveBeenCalledTimes(1);
  toggle(true);
  check.mockImplementationOnce(async () => {
    clock.advance(30 * minute);
    return clean();
  });
  clock.advance(minute);
  await tick();
  expect(check).toHaveBeenCalledTimes(3);
  expect(removed).toHaveBeenCalledTimes(1);
  await cleanup.close();
});

test("only a ready merged checkout with a deletable branch reaches removal", async () => {
  const { cleanup, clock, store, check, merged, removed, notices, toggle, options, db } = setup(15);
  store.setWorktreeState("1", "missing", null);
  db.prepare("UPDATE worktrees SET created=? WHERE id='2'").run(clock.now() - minute);
  merged.mockResolvedValueOnce(undefined);
  for (const fields of [
    { present: false },
    { untracked: { count: 1, paths: [] } },
    { locked: { reason: "locked" } },
    { submodules: true },
    { head: "b".repeat(40) },
    { branch: { tip, name: "topic", delete: false } },
    { unpushed: { count: 1, more: false, commits: [] } },
    { unpushed: { count: 0, more: true, commits: [] } },
  ]) {
    check.mockResolvedValueOnce({ ...clean(), ...fields });
  }
  options.checks.inspect = async (row, check) =>
    row.id === "12" ? { reason: "nested_repository", message: "nested" } : blocker(check);
  merged.mockImplementation(async (row) =>
    row.id === "13" && removed.mock.calls.length > 0
      ? undefined
      : { tip, evidence: { kind: "pullRequest", number: 42 } },
  );
  removed.mockImplementationOnce(async (_, __, options) => {
    const check = clean();
    expect(await options.cleanup!.confirm(check)).toBe(false);
    return { removed: false, check };
  });
  removed.mockResolvedValueOnce({ removed: true, branchDeleted: false, folderLeft: true });
  removed.mockRejectedValueOnce(new MethodError(errorCode.gitFailed, "denied"));
  toggle(true);
  clock.advance(minute);
  await tick();
  expect(removed.mock.calls.map(([id]) => id)).toEqual(["13", "14", "15"]);
  expect(notices.mock.calls).toEqual([
    [
      "14",
      expect.stringContaining(
        "kept its branch 14: its pull request #42 was merged. The folder was left",
      ),
      "cleanup",
    ],
  ]);
  await cleanup.close();
});

test("a queued archive command protects the worktree from an earlier plan and the automatic sweep", async () => {
  const { cleanup, options, batch, removed, clock, toggle } = setup();
  const { plan } = await cleanup.plan();
  options.archiveCommands = { held: (id) => id === "1" };
  expect((await batch(plan)).results).toMatchObject([{ outcome: "refused", code: "session_busy" }]);
  expect((await cleanup.plan()).skipped).toMatchObject([{ session: "1", reason: "terminal" }]);
  toggle(true);
  clock.advance(minute);
  await tick();
  expect(removed).not.toHaveBeenCalled();
  options.archiveCommands.held = () => false;
  expect((await cleanup.plan()).proposed).toMatchObject([{ session: "1" }]);
});

test("a terminal opened after review, including an exited one, refuses removal", async () => {
  const { cleanup, options, batch, removed } = setup();
  const { plan } = await cleanup.plan();
  options.terminals.list = () => [
    { state: "exited" } as Result<"terminals.list">["terminals"][number],
  ];
  expect((await batch(plan)).results).toMatchObject([{ outcome: "refused", code: "session_busy" }]);
  expect(removed).not.toHaveBeenCalled();
});

test("a finished setup terminal allows removal, a running setup or a lost terminal does not", async () => {
  const { cleanup, options, batch, removed } = setup();
  options.terminals.isSetup = () => true;
  for (const state of ["running", "lost"] as const) {
    const { plan } = await cleanup.plan();
    options.terminals.list = () => [{ state } as Result<"terminals.list">["terminals"][number]];
    expect((await batch(plan)).results).toMatchObject([{ code: "session_busy" }]);
    options.terminals.list = () => [];
  }
  const { plan } = await cleanup.plan();
  options.setups.running = () => true;
  expect((await batch(plan)).results).toMatchObject([{ code: "session_busy" }]);
  expect(removed).not.toHaveBeenCalled();
  options.setups.running = () => false;
  options.terminals.list = () => [
    { state: "exited" } as Result<"terminals.list">["terminals"][number],
  ];
  const last = await cleanup.plan();
  expect((await batch(last.plan)).results).toMatchObject([{ outcome: "removed" }]);
});

test("a lost setup terminal holds the worktree until a later attempt succeeded", async () => {
  const { cleanup, options } = setup();
  options.terminals.isSetup = () => true;
  options.terminals.list = () => [
    { id: "lost", state: "lost" } as Result<"terminals.list">["terminals"][number],
  ];
  const held = async () => (await cleanup.plan()).skipped.map(({ message }) => message);
  const first = { terminal: "lost", state: "failed" };
  options.setups.attempts = () => [first];
  expect(await held()).toEqual(["Close the session's lost terminal first."]);
  options.setups.attempts = () => [first, { terminal: "next", state: "failed" }];
  expect(await held()).toEqual(["Close the session's lost terminal first."]);
  options.setups.attempts = () => [first, { terminal: "next", state: "succeeded" }];
  expect(await held()).toEqual([]);
  options.programsOf = (marks) => (marks.has("lost") ? [{ pid: 42, start: "1", group: 42 }] : []);
  expect(await held()).toEqual([expect.stringMatching(/setup started still runs, process 42/)]);
});

test("a worktree that ran setup stays when the programs of the computer cannot be listed", async () => {
  const { cleanup, options, batch, removed } = setup();
  options.programsOf = () => {
    throw new Error("no process list");
  };
  const { plan } = await cleanup.plan();
  options.setups.attempts = () => [{ terminal: "done", state: "succeeded" }];
  expect((await batch(plan)).results).toMatchObject([
    { code: "session_busy", message: expect.stringMatching(/cannot check whether programs/) },
  ]);
  expect((await cleanup.plan()).skipped).toMatchObject([{ reason: "terminal" }]);
  expect(removed).not.toHaveBeenCalled();
});

test("a different record, unattached worktree or changed idle threshold cannot authorize removal", async () => {
  const { cleanup, db, batch, merged, settings, clock, removed } = setup(3);
  db.exec(
    "UPDATE sessions SET worktree_id=NULL WHERE id='1'; UPDATE worktrees SET session_id=NULL WHERE id='2'",
  );
  merged.mockResolvedValue(undefined);
  db.prepare("UPDATE worktrees SET created=? WHERE id='3'").run(clock.now() - 15 * day);
  const { plan, proposed } = await cleanup.plan();
  expect(proposed.map((item) => item.session)).toEqual(["3"]);
  settings.worktreeIdleDays = 365;
  expect((await batch(plan, ["3"])).results).toMatchObject([{ outcome: "changed" }]);
  settings.worktreeIdleDays = 14;
  const second = await cleanup.plan();
  db.exec("UPDATE sessions SET worktree_id='1' WHERE id='3'");
  expect((await batch(second.plan, ["3"])).results).toMatchObject([{ outcome: "changed" }]);
  expect(removed).not.toHaveBeenCalled();
});

test("a terminal already past folder lookup refuses cleanup without starting the host", async () => {
  const { clock, cleanup, options, batch, removed } = setup();
  const hold = gate();
  const opening = gate();
  const terminals = new Terminals({
    dataDir,
    clock,
    log: () => {},
    folder: async () => folder,
    environment: async () => {
      opening.release();
      await hold.wait;
      return { HOME: home };
    },
    shell: () => {
      throw new Error("No shell should start");
    },
    launch: () => {
      throw new Error("No host should start");
    },
  });
  options.terminals = terminals;
  const { plan } = await cleanup.plan();
  const controller = new AbortController();
  const creating = terminals.create(
    { session: "1" },
    { cols: 80, rows: 24 },
    "agent",
    controller.signal,
  );
  try {
    await opening.wait;
    expect((await batch(plan)).results).toMatchObject([
      { outcome: "refused", code: "session_busy" },
    ]);
    expect(removed).not.toHaveBeenCalled();
  } finally {
    controller.abort();
    hold.release();
    await expect(creating).rejects.toMatchObject({ name: "AbortError" });
    terminals.stop();
  }
});

test("a database failure escapes the plan instead of becoming a skipped row", async () => {
  const { cleanup, options } = setup();
  const failure = Object.assign(new Error("database failed"), { code: "ERR_SQLITE_ERROR" });
  options.sessions.pullRequest = () => {
    throw failure;
  };
  await expect(cleanup.plan()).rejects.toBe(failure);
});

test("a sweep disabled and enabled again while a check is pending keeps the new one-minute timer", async () => {
  const { cleanup, clock, toggle, check, removed } = setup();
  const held = gate();
  check.mockImplementationOnce(async () => {
    await held.wait;
    return clean();
  });
  toggle(true);
  clock.advance(minute);
  await tick();
  toggle(false);
  toggle(true);
  held.release();
  await tick();
  expect(removed).not.toHaveBeenCalled();
  clock.advance(minute);
  await tick();
  expect(removed).toHaveBeenCalledTimes(1);
  await cleanup.close();
});

test("inherited turns and terminals protect the worktree up to the next owner", async () => {
  const { cleanup, db, store, options, clock, batch, removed } = setup(2);
  db.exec(`INSERT INTO sessions (id,project_id,agent,title,state,created,last_activity,seq,parent_id,started_by)
    VALUES ('child','p','fake','','working',1,1,0,'1','1');
    UPDATE sessions SET parent_id='child',started_by='child' WHERE id='2'`);
  const plan = await cleanup.plan();
  expect(plan.skipped).toMatchObject([{ session: "1", reason: "working" }]);
  expect(plan.proposed).toMatchObject([{ session: "2" }]);
  db.exec("UPDATE sessions SET state='done' WHERE id='child'");
  store.endWorktreeTurn(store.session("child")!, clock.now());
  expect((await cleanup.plan()).skipped).toMatchObject([{ session: "1", reason: "recent" }]);
  clock.advance(61 * minute);
  const reviewed = await cleanup.plan();
  expect(reviewed.proposed).toHaveLength(2);
  const settled: string[] = [];
  options.terminals.settleSession = async (id) => {
    settled.push(id);
  };
  options.terminals.opening = (id) => id === "child" && settled.includes(id);
  await batch(reviewed.plan, ["1"]);
  expect(removed).not.toHaveBeenCalled();
  expect((await cleanup.plan()).skipped).toMatchObject([{ session: "1", reason: "terminal" }]);
});
