import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vite-plus/test";
import { openStorage } from "../storage.ts";
import { migrations } from "../migrations.ts";
import {
  connect,
  dataDir,
  folder,
  refusal,
  start,
  startSession,
  timeline,
  turn,
  useSessionServers,
} from "../test-session-server.ts";

useSessionServers();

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
      "INSERT INTO sessions (id,project_id,agent,title,state,created,last_activity,seq,usage_so_far) VALUES ('s','p','fake','','done',?,?,1,?)",
    )
    .run(now, now, totals);
  old
    .prepare(
      "INSERT INTO usage(session_id,project_id,agent,turn_seq,at,input,output,cache_read,cache_write) VALUES ('s','p','fake',1,?,42,1,0,0)",
    )
    .run(now);
  old.close();
  await start();
  const backups = readdirSync(join(dataDir, "backups"));
  expect(backups).toEqual([expect.stringMatching(new RegExp("^server-v" + previous + "-"))]);
  for (const [file, version] of [
    [path, migrations.length],
    [join(dataDir, "backups", backups[0]!), previous],
  ] as const) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(version);
      expect(db.prepare("SELECT usage_so_far FROM sessions").get()?.usage_so_far).toBe(totals);
      expect(db.prepare("SELECT input FROM usage").get()?.input).toBe(42);
      if (file === path)
        expect(db.prepare("SELECT continue_at,continue_count FROM sessions").get()).toEqual({
          continue_at: null,
          continue_count: 0,
        });
    } finally {
      db.close();
    }
  }
});

test("limits follow the agent list, the fake can spend once per request, and a spend leaves the waiting session alone", async () => {
  await start();
  const client = await connect();
  const { client: peer } = client;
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
