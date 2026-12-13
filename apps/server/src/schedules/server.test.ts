import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vite-plus/test";
import { migrations } from "../migrations.ts";
import { openStorage } from "../storage.ts";
import {
  addProject,
  connect,
  dataDir,
  folder,
  refusal,
  start,
  startSession,
  stop,
  timeline,
  useSessionServers,
  waitForState,
} from "../test-session-server.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

test.each([21, 22, 23])(
  "migrating version %i backs up the queue and preserves the wait without adding origins",
  async (version) => {
    mkdirSync(dataDir, { mode: 0o700 });
    const options = { dataDir, uid: process.getuid!(), stopRequested: () => false };
    const old = await openStorage({ ...options, migrations: migrations.slice(0, version) });
    old.db.prepare("INSERT INTO projects(id,name,path) VALUES('p','API',?)").run(folder);
    old.db
      .exec(`INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq,continue_at,continue_count)
    VALUES('s','p','fake','Review','error',1,1,0,420000,2);
    INSERT INTO queue_entries(session_id,id,position,kind,text,at) VALUES('s','m',1,'follow-up','go',1)`);
    if (version === 23) old.db.exec("UPDATE sessions SET pending_handover=1");
    old.db.close();
    const current = await openStorage({ ...options, migrations });
    const backups = readdirSync(current.backupsFolder);
    expect(backups).toEqual([expect.stringContaining(`server-v${version}-`)]);
    const backup = new DatabaseSync(join(current.backupsFolder, backups[0]!), { readOnly: true });
    try {
      expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(version);
      expect(current.db.prepare("PRAGMA user_version").get()?.user_version).toBe(migrations.length);
      const fresh = new DatabaseSync(":memory:");
      try {
        for (const migration of migrations) migration.run(fresh);
        const schema = "SELECT type,name,sql FROM sqlite_schema ORDER BY type,name";
        expect(current.db.prepare(schema).all()).toEqual(fresh.prepare(schema).all());
      } finally {
        fresh.close();
      }
      expect(
        current.db.prepare("SELECT pending_handover FROM sessions").get()?.pending_handover,
      ).toBe(version === 23 ? 1 : null);
      for (const db of [backup, current.db]) {
        expect(db.prepare("SELECT title,continue_at,continue_count FROM sessions").get()).toEqual({
          title: "Review",
          continue_at: 420000,
          continue_count: 2,
        });
        expect(db.prepare("SELECT kind,text FROM queue_entries").get()).toEqual({
          kind: "follow-up",
          text: "go",
        });
      }
      for (const table of ["sessions", "queue_entries"]) {
        expect(() => backup.prepare("SELECT schedule_id FROM " + table)).toThrow();
        expect(
          current.db.prepare("SELECT schedule_id FROM " + table).get()?.schedule_id,
        ).toBeNull();
      }
    } finally {
      backup.close();
      current.db.close();
    }
  },
);

test("socket methods create, edit, run, page and forget a schedule without accepting forged attribution", async () => {
  const server = await start("sessions", { WHALESHARK_TERMINAL_HOST: "detached" });
  const client = await connect();
  const session = await startSession(client);
  const input = {
    name: "Daily",
    enabled: false,
    prompt: "\u0001".repeat(8000),
    trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
    target: { kind: "self", session },
    createdBy: { kind: "agent", session },
    modeCap: "ask",
  } as const;
  const { schedule } = await client.client.call("schedules.create", input);
  const { id } = schedule;
  expect(schedule).toMatchObject({
    createdBy: { kind: "person" },
    modeCap: null,
    nextDueAt: null,
    prompt: input.prompt,
  });
  expect(await client.client.call("schedules.get", { id })).toEqual({ schedule });
  expect(
    await refusal(
      client.client.call("schedules.update", {
        id,
        trigger: {
          kind: "time",
          time: { kind: "daily", days: ["sun"], times: ["09:00"], zone: "Unknown/Nowhere" },
        },
      }),
    ),
  ).toMatchObject({ code: "invalid_params" });
  const edited = await client.client.call("schedules.update", {
    id,
    prompt: "default",
    name: "Edited",
  });
  expect(edited.schedule.prompt).toBe("default");
  await client.client.call("sessions.archive", { session, archived: true });
  for (let i = 0; i < 2; i++) await client.client.call("schedules.runNow", { id });
  const first = await client.client.call("schedules.runs", { id, limit: 1 });
  expect(first).toMatchObject({ runs: [{ manual: true, outcome: "skipped" }], more: true });
  const last = await client.client.call("schedules.runs", { id, before: first.runs[0]!.id });
  expect(last.more).toBe(false);
  expect(last.runs).toHaveLength(1);
  expect(last.runs[0]!.id).not.toBe(first.runs[0]!.id);
  const other = (await client.client.call("schedules.create", input)).schedule;
  expect(
    await refusal(
      client.client.call("schedules.runs", { id: other.id, before: first.runs[0]!.id }),
    ),
  ).toMatchObject({ code: "not_found" });
  for (let i = 2; i < 200; i++) await client.client.call("schedules.runNow", { id });
  const page = await client.client.call("schedules.runs", { id, limit: 200 });
  expect(page.more).toBe(false);
  expect(page.runs).toHaveLength(200);
  expect(page.runs.slice(-2)).toEqual([...first.runs, ...last.runs]);
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(1024 * 1024);
  await client.client.call("sessions.archive", { session, archived: false });
  const forged = { session, text: "default", automatic: "schedule", automaticId: id };
  await client.client.call("sessions.send", forged);
  await waitForState(client, session, "done");
  expect((await timeline(client, session))[0]).not.toHaveProperty("automatic");
  await client.client.call("schedules.runNow", { id });
  expect((await timeline(client, session)).filter((item) => "automaticId" in item)).toMatchObject([
    { kind: "user", automatic: "schedule", automaticId: id },
  ]);
  await client.client.call("schedules.delete", { id });
  expect(
    await refusal(client.client.call("schedules.update", { id, enabled: false })),
  ).toMatchObject({ code: "not_found" });
  for (const method of [
    "schedules.get",
    "schedules.delete",
    "schedules.runNow",
    "schedules.runs",
  ] as const)
    expect(await refusal(client.client.call(method, { id }))).toMatchObject({ code: "not_found" });
  await stop(server);
});

test("a new session keeps its schedule and waits for the person to answer trust", async () => {
  const server = await start("sessions", { WHALESHARK_TERMINAL_HOST: "detached" });
  const client = await connect();
  const project = await addProject(client, "ask");
  const {
    schedule: { id },
  } = await client.client.call("schedules.create", {
    name: "Review",
    enabled: true,
    prompt: "default",
    trigger: { kind: "time", time: { kind: "every", minutes: 60 } },
    target: { kind: "new", project, agent: "fake" },
  });
  await client.client.call("schedules.runNow", { id });
  const session = await vi.waitFor(
    async () => {
      const { runs } = await client.client.call("schedules.runs", { id });
      expect(runs[0]?.outcome).toBe("started");
      return runs[0]!.session!;
    },
    { timeout: 30000 },
  );
  await waitForState(client, session, "needs-you");
  const followUp = await client.client.call("schedules.create", {
    name: "Follow up",
    enabled: false,
    prompt: "Follow up after trust",
    trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
    target: { kind: "self", session },
  });
  await client.client.call("schedules.runNow", { id: followUp.schedule.id });
  expect(
    (await client.client.call("schedules.runs", { id: followUp.schedule.id })).runs,
  ).toMatchObject([{ outcome: "sent", session }]);
  expect((await client.client.call("sessions.queue", { session })).entries).toMatchObject([
    { kind: "follow-up", text: "Follow up after trust" },
  ]);
  await client.client.call("schedules.delete", { id });
  const result = await client.client.call("sessions.get", { sessions: [session] });
  expect(result.sessions[0]?.data).toMatchObject({
    state: "needs-you",
    startedBy: null,
    parent: null,
    schedule: id,
    request: { kind: "trust" },
  });
  expect((await timeline(client, session))[0]).toMatchObject({
    kind: "user",
    automatic: "schedule",
    automaticId: id,
  });
  await stop(server);
});

test("the socket accepts 100 schedules including disabled ones and refuses the 101st", async () => {
  const server = await start("sessions", { WHALESHARK_TERMINAL_HOST: "detached" });
  const client = await connect();
  const session = await startSession(client);
  const create = () =>
    client.client.call("schedules.create", {
      name: "Check",
      enabled: false,
      prompt: "Check",
      trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
      target: { kind: "self", session },
    });
  for (let i = 0; i < 100; i++) await create();
  expect(await refusal(create())).toMatchObject({
    code: "limit_reached",
    message: expect.stringContaining("100"),
  });
  await stop(server);
});

test("the socket refuses a signed-out agent even when no model is selected", async () => {
  const server = await start("claude-code-signed-out", { WHALESHARK_TERMINAL_HOST: "detached" });
  const client = await connect();
  const project = await addProject(client);
  expect(
    await refusal(
      client.client.call("schedules.create", {
        name: "Check",
        enabled: true,
        prompt: "Check",
        trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
        target: { kind: "new", project, agent: "claudecode" },
      }),
    ),
  ).toMatchObject({ code: "agent_unavailable" });
  await stop(server);
});
