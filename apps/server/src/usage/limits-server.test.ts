import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { customLimitsFeature, usageChoiceFeature } from "@whaleshark/protocol";
import { beforeEach, describe, expect, test } from "vite-plus/test";
import { startFoldersFile } from "../claude-code-stand-in-scripts.ts";
import { openStorage } from "../storage.ts";
import { latestVersion, migrations } from "../migrations.ts";
import {
  allowUsage,
  connect,
  dataDir,
  folder,
  home,
  isRunning,
  refusal,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
} from "../test-session-server.ts";
import type { ServerProcess } from "../test-support.ts";

useSessionServers();

async function checkUsageShutdown(server: ServerProcess, beforeStop: (pid: number) => void) {
  let pid = 0;
  try {
    let dir: string;
    let reading: Promise<unknown>;
    try {
      const client = await connect();
      await allowUsage(client, "claudecode");
      reading = client.client.call("usage.limits", {}).catch(() => {});
      const marker = join(home, "usage-started");
      await expect
        .poll(() => existsSync(marker), {
          timeout: 4000,
          message: "The stand-in did not publish usage-started",
        })
        .toBe(true);
      pid = Number(readFileSync(marker, "utf8"));
      expect(pid).toBeGreaterThan(1);
      dir = readFileSync(join(home, startFoldersFile), "utf8").trim();
      expect(existsSync(dir)).toBe(true);
      beforeStop(pid);
    } finally {
      await stop(server);
    }
    await reading;
    expect(isRunning(pid)).toBe(false);
    expect(existsSync(dir)).toBe(false);
  } finally {
    if (pid > 1 && isRunning(pid)) process.kill(pid, "SIGKILL");
  }
}

test("stopping the server during get_usage kills a child that ignores SIGTERM and removes its directory", async () => {
  const server = await start("claude-code-ignore-usage-term");
  await checkUsageShutdown(server, (pid) => expect(isRunning(pid)).toBe(true));
});

test("the previous database is backed up with usage intact and no continues scheduled", async () => {
  const previous = migrations.findIndex(
    (m) => m.name === "continue sessions after a plan limit resets",
  );
  expect(previous).toBeGreaterThan(0);
  mkdirSync(dataDir, { mode: 0o700 });
  const path = join(dataDir, "server.db");
  const { db: old } = await openStorage({
    dataDir,
    uid: process.getuid!(),
    stopRequested: () => false,
    migrations: migrations.slice(0, previous),
  });
  const totals = JSON.stringify({ cost: "1.23", models: [] });
  const now = Date.now();
  old.prepare("INSERT INTO projects (id,name,path) VALUES ('p','Test',?)").run(folder);
  old
    .prepare(
      `INSERT INTO sessions (id,project_id,agent,title,state,created,last_activity,seq,usage_so_far,started_by)
       VALUES ('launcher','p','fake','','idle',1,1,0,NULL,NULL),
              ('s','p','fake','','done',?,?,1,?,'launcher')`,
    )
    .run(now, now, totals);
  old
    .prepare(
      "INSERT INTO usage(session_id,project_id,agent,turn_seq,at,input,output,cache_read,cache_write) VALUES ('s','p','fake',1,?,42,1,0,0)",
    )
    .run(now);
  old
    .prepare("INSERT INTO word_list_terms VALUES ('t','p','Whaleshark','whaleshark','[]',?)")
    .run(now);
  old
    .prepare(`INSERT INTO session_pull_requests (session_id,forge,host,owner,name,number,url,title,state,head,base,head_commit,checks,linked_by,linked_at,checked_at)
    VALUES ('s','github','github.com','ada','app',42,'https://github.com/ada/app/pull/42','A title','open','topic','main',?,?,'branch',?,?)`)
    .run(
      "a".repeat(40),
      JSON.stringify({ summary: "passed", counts: { failed: 0, pending: 0, passed: 1 } }),
      now,
      now,
    );
  const term = old.prepare("SELECT * FROM word_list_terms").get();
  const link = old.prepare("SELECT * FROM session_pull_requests").get();
  old.close();
  const { db: migrated, backupsFolder } = await openStorage({
    dataDir,
    uid: process.getuid!(),
    stopRequested: () => false,
    migrations,
  });
  migrated.close();
  const backups = readdirSync(backupsFolder);
  expect(backups).toEqual([expect.stringMatching(new RegExp("^server-v" + previous + "-"))]);
  for (const [file, version] of [
    [path, latestVersion(migrations)],
    [join(backupsFolder, backups[0]!), previous],
  ] as const) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(version);
      expect(
        db.prepare("SELECT started_by, usage_so_far FROM sessions WHERE id = 's'").get(),
      ).toEqual({
        started_by: "launcher",
        usage_so_far: totals,
      });
      expect(db.prepare("SELECT input FROM usage").get()?.input).toBe(42);
      expect(db.prepare("SELECT * FROM word_list_terms").get()).toEqual(term);
      expect(db.prepare("SELECT * FROM session_pull_requests").get()).toMatchObject(link!);
      if (file === path)
        expect(db.prepare("SELECT continue_at,continue_count FROM sessions").all()).toEqual([
          { continue_at: null, continue_count: 0 },
          { continue_at: null, continue_count: 0 },
        ]);
    } finally {
      db.close();
    }
  }
});

describe("usage limits on a running server", () => {
  beforeEach(async () => {
    await start();
  });

  test("only clients with custom limits can read or edit a source", async () => {
    const { client } = await connect();
    expect(await client.call("usage.limitSource", {})).toEqual({
      name: null,
      address: null,
      keySet: false,
      enabled: false,
    });
    expect(await client.call("usage.customLimits", {})).toEqual({ source: null });
    const { client: old } = await connect(undefined, customLimitsFeature);
    for (const request of [
      () => old.call("usage.limitSource", {}),
      () => old.call("usage.setLimitSource", { address: "http://localhost/custom" }),
      () => old.call("usage.enableLimitSource", { enabled: true }),
      () => old.call("usage.disconnectLimitSource", {}),
      () => old.call("usage.customLimits", {}),
    ])
      expect((await refusal(request())).code).toBe("unsupported");
  });

  test("no program is asked before a yes, and an app that cannot ask says so", async () => {
    const { client: peer } = await connect();
    const started = join(home, "usage-started");
    const read = async (from: typeof peer) =>
      (await from.call("usage.limits", { refresh: true })).agents.slice(0, 2);
    expect(await read(peer)).toMatchObject([
      { agent: "fake", state: "missing", limits: null, choice: "open" },
      { agent: "claudecode", state: "missing", limits: null, choice: "open" },
    ]);
    const { client: older } = await connect(undefined, usageChoiceFeature);
    const entries = await read(older);
    expect(entries).toMatchObject([
      { state: "failed", message: expect.stringContaining("Update this app") },
      { state: "failed" },
    ]);
    expect(entries[0]).not.toHaveProperty("choice");
    expect((await refusal(peer.call("usage.spendReset", { agent: "fake" }))).code).toBe(
      "not_allowed",
    );
    expect(existsSync(started)).toBe(false);
    await peer.call("settings.update", { usageSources: { fake: true, claudecode: false } });
    for (const from of [peer, older]) {
      const [fake, claude] = await read(from);
      expect(fake).toMatchObject({ state: "ok", limits: { banked: 2 } });
      expect(claude).toMatchObject({ state: "missing", limits: null, message: null });
    }
  });

  test("limits follow the agent list, the fake can spend once per request, and a spend leaves the waiting session alone", async () => {
    const client = await connect();
    const { client: peer } = client;
    await allowUsage(client, "fake", "claudecode");
    const reading = await peer.call("usage.limits", {});
    const agents = await peer.call("agents.list", {});
    expect(reading.agents.map((entry) => entry.agent)).toEqual(
      agents.agents.map((entry) => entry.id),
    );
    expect(reading.agents[0]).toMatchObject({
      agent: "fake",
      state: "ok",
      limits: { banked: 2, windows: [{ id: "five-hour" }, { id: "weekly" }] },
    });
    expect(reading.agents[1]).toMatchObject({
      agent: "claudecode",
      state: "ok",
      limits: { plan: "pro" },
      spendReset: false,
    });
    expect(reading.agents[2]).toMatchObject({
      state: "missing",
      limits: null,
      message: null,
      readAt: null,
    });
    const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
    try {
      expect(db.prepare("SELECT * FROM usage").all()).toEqual([]);
      const session = await startSession(client);
      const data = async () =>
        (await peer.call("sessions.get", { sessions: [session] })).sessions[0]?.data;
      await peer.call("settings.update", { continueAfterLimit: true, snoozeUntilLimit: true });
      expect(await turn(client, session, "limit-stop-wrong")).toBe("error");
      expect((await data())?.limitWait).toEqual({ resetsAt: null, action: "none" });
      expect(await turn(client, session, "limit-event")).toBe("done");
      const current = await peer.call("usage.limits", {});
      const resetsAt = current.agents[0]?.limits?.windows[0]?.resetsAt;
      expect(current.agents[0]?.limits?.windows[0]?.percentUsed).toBe(100);
      expect(await turn(client, session, "limit-stop-unknown")).toBe("error");
      expect((await timeline(client, session)).at(-1)).toMatchObject({
        kind: "turn-end",
        limit: { resetsAt },
      });
      expect(await data()).toMatchObject({
        snoozedUntil: resetsAt,
        limitWait: { resetsAt, action: "continue" },
      });
      const spend = () => peer.call("usage.spendReset", { agent: "fake" });
      expect(await spend()).toMatchObject({ state: "ok", limits: { banked: 1 } });
      expect((await data())?.limitWait).toEqual({ resetsAt, action: "continue" });
      await peer.call("settings.update", { continueAfterLimit: false });
      expect((await data())?.limitWait).toEqual({ resetsAt, action: "snooze" });
      expect(db.prepare("SELECT continue_at FROM sessions").get()?.continue_at).toBeNull();
      expect(await spend()).toMatchObject({ limits: { banked: 0 } });
      expect(await refusal(spend())).toMatchObject({ code: "failed" });
      expect(await turn(client, session, "limit-stop")).toBe("error");
      expect((await data())?.limitWait?.resetsAt).toBeGreaterThan(Date.now());
    } finally {
      db.close();
    }
  });
});
