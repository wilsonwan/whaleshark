import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { ScheduleStore } from "./store.ts";
import { migrations, scheduleApprovalMigration, scheduleCheckMigration } from "../migrations.ts";
import { openStorage } from "../storage.ts";
import {
  addProject,
  connect,
  folder,
  home,
  refusal,
  root,
  start,
  startSession,
  stop,
  timeline,
  useSessionServers,
  waitForState,
  waitUntilGone,
} from "../test-session-server.ts";
import { TestClock } from "../test-sessions.ts";
import type { ProtocolClient, ServerProcess } from "../test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

function storageFolder() {
  const path = mkdtempSync(join(tmpdir(), "schedule-migration-"));
  onTestFinished(() => rmSync(path, { recursive: true, force: true }));
  return { dataDir: join(path, "data"), folder: join(path, "project") };
}

test.each([21, 23])(
  "migrating version %i backs up the queue and preserves the wait without adding origins",
  async (version) => {
    const { dataDir, folder } = storageFolder();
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

test("the update turns off automations whose script still waits, and leaves the others alone", async () => {
  const { dataDir } = storageFolder();
  mkdirSync(dataDir, { mode: 0o700 });
  const options = { dataDir, uid: process.getuid!(), stopRequested: () => false };
  const old = await openStorage({
    ...options,
    migrations: migrations.slice(0, scheduleApprovalMigration - 1),
  });
  const definition = JSON.stringify({
    name: "Review",
    prompt: "Go",
    createdBy: { kind: "agent", session: "s" },
    modeCap: "auto",
    createdAt: 1,
    trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
    target: { kind: "self", session: "s" },
  });
  const key = (letter: string) => letter.repeat(22);
  const add = old.db.prepare(
    "INSERT INTO schedules (id,definition,enabled,next_due_at,updated_at,disabled_reason,script,script_approved) VALUES(?,?,?,?,1,?,?,?)",
  );
  add.run(key("a"), definition, 1, 900001, null, "exit 1", 0);
  add.run(key("b"), definition, 1, 900001, null, "exit 1", 1);
  add.run(key("c"), definition, 1, 900001, null, null, 0);
  add.run(key("d"), definition, 0, null, "the session that made it was archived", "exit 1", 0);
  old.db.close();
  const { db } = await openStorage({ ...options, migrations });
  try {
    const store = new ScheduleStore(db);
    expect(store.get(key("a"))).toMatchObject({
      enabled: false,
      nextDueAt: null,
      disabledReason: expect.stringContaining("waiting for you to allow it"),
      check: { script: "exit 1", approved: true },
    });
    expect(store.get(key("a")).updatedAt).toBeGreaterThan(1);
    for (const id of [key("b"), key("c")])
      expect(store.get(id)).toMatchObject({
        enabled: true,
        nextDueAt: 900001,
        disabledReason: null,
        updatedAt: 1,
      });
    expect(store.get(key("d"))).toMatchObject({
      enabled: false,
      disabledReason: "the session that made it was archived",
    });
    expect(store.due(Date.now()).map((row) => row.id)).toEqual([key("b"), key("c")]);
  } finally {
    db.close();
  }
});

test.each([24, scheduleCheckMigration - 1])(
  "the check migration from %i backs up unchecked schedules, claims and history",
  async (version) => {
    const { dataDir, folder } = storageFolder();
    mkdirSync(dataDir, { mode: 0o700 });
    const options = { dataDir, uid: process.getuid!(), stopRequested: () => false };
    const old = await openStorage({ ...options, migrations: migrations.slice(0, version) });
    const id = "a".repeat(22);
    const run = "b".repeat(22);
    const definition = {
      name: "Review",
      prompt: "Go",
      createdBy: { kind: "person" },
      modeCap: null,
      createdAt: 1,
      trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
      target: { kind: "new", agent: "fake", project: "p" },
    };
    old.db
      .prepare(
        "INSERT INTO schedules (id,definition,enabled,next_due_at,updated_at) VALUES(?,?,1,900001,1)",
      )
      .run(id, JSON.stringify(definition));
    old.db.prepare("INSERT INTO schedule_claims VALUES(?,1)").run(id);
    old.db
      .prepare(
        "INSERT INTO schedule_runs(id,schedule,due_at,started_at,ended_at,outcome,manual) VALUES(?,?,1,1,2,'started',0)",
      )
      .run(run, id);
    const held = "c".repeat(22);
    const hasMoves = version >= 25;
    if (hasMoves) {
      old.db
        .prepare(
          "INSERT INTO schedule_runs(id,schedule,due_at,started_at,outcome,manual) VALUES(?,?,2,2,'starting',0)",
        )
        .run(held, id);
      old.db.prepare("INSERT INTO worktree_move_deliveries(run,definition) VALUES(?,?)").run(
        held,
        JSON.stringify({
          ...definition,
          id,
          enabled: true,
          nextDueAt: 900001,
          updatedAt: 1,
          disabledReason: null,
        }),
      );
    }
    if (version === scheduleCheckMigration - 1) {
      old.db.prepare("INSERT INTO projects(id,name,path) VALUES('p','API',?)").run(folder);
      old.db.exec(`
        INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq)
          VALUES('s','p','fake','Review','done',1,1,1);
        INSERT INTO terminal_jobs(id,session,name,created,state,ended,code,told)
          VALUES('t-job','s','Build',1,'exited',2,0,1);
        INSERT INTO queue_entries(session_id,id,position,kind,text,at,job_id)
          VALUES('s','job',1,'follow-up','Done',2,'t-job');
      `);
      old.db
        .prepare(
          "INSERT INTO queue_entries(session_id,id,position,kind,text,at,schedule_id) VALUES('s','review',2,'follow-up','Go',3,?)",
        )
        .run(id);
    }
    old.db.close();
    const { db, backupsFolder } = await openStorage({ ...options, migrations });
    const backups = readdirSync(backupsFolder);
    expect(backups).toEqual([expect.stringContaining(`server-v${version}-`)]);
    const backup = new DatabaseSync(join(backupsFolder, backups[0]!), {
      readOnly: true,
    });
    try {
      expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(version);
      expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(migrations.length);
      expect(() => backup.prepare("SELECT script FROM schedules")).toThrow();
      expect(backup.prepare("SELECT id FROM schedule_runs WHERE id=?").get(run)?.id).toBe(run);
      const store = new ScheduleStore(db);
      if (version === scheduleCheckMigration - 1) {
        for (const storage of [backup, db]) {
          expect(storage.prepare("SELECT id,session,told FROM terminal_jobs").all()).toEqual([
            { id: "t-job", session: "s", told: 1 },
          ]);
          expect(
            storage.prepare("SELECT job_id,schedule_id FROM queue_entries ORDER BY position").all(),
          ).toEqual([
            { job_id: "t-job", schedule_id: null },
            { job_id: null, schedule_id: id },
          ]);
        }
      }
      if (hasMoves) {
        expect(backup.prepare("SELECT run FROM worktree_move_deliveries").get()?.run).toBe(held);
        expect(store.heldForMoves()).toMatchObject([
          {
            run: { id: held, outcome: "starting" },
            schedule: { id, prompt: definition.prompt },
          },
        ]);
      }
      const schedule = store.get(id);
      expect(schedule).toEqual({
        ...definition,
        id,
        check: null,
        enabled: true,
        nextDueAt: 900001,
        updatedAt: 1,
        disabledReason: null,
      });
      store.save({ ...schedule, name: "Edited" });
      expect(store.get(id).check).toBeNull();
      expect(store.runs({ id }).runs).toEqual([
        ...(hasMoves
          ? [expect.objectContaining({ id: held, outcome: "starting", endedAt: null })]
          : []),
        {
          id: run,
          schedule: id,
          dueAt: 1,
          startedAt: 1,
          endedAt: 2,
          outcome: "started",
          manual: false,
          session: null,
          reason: null,
        },
      ]);
      expect(db.prepare("SELECT * FROM schedule_claims").get()).toEqual({
        schedule: id,
        due_at: 1,
      });
    } finally {
      backup.close();
      db.close();
    }
  },
);

describe("one server", () => {
  useSessionServers("all");

  let server: ServerProcess;
  let client: ProtocolClient;
  let project: string;

  beforeAll(async () => {
    server = await start("sessions", { WHALESHARK_TERMINAL_HOST: "detached", SHELL: "/bin/sh" });
    client = await connect();
    project = await addProject(client);
  });

  afterAll(async () => {
    await stop(server);
    expect(server.stderr()).not.toContain("nothing");
  });

  test("socket methods create, edit, run, page and forget a schedule without accepting forged attribution", async () => {
    const session = await startSession(client, "fake", project);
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
    await client.client.call("sessions.archive", { session, archived: false });
    const forged = { session, text: "default", automatic: "schedule", automaticId: id };
    await client.client.call("sessions.send", forged);
    await waitForState(client, session, "done");
    expect((await timeline(client, session))[0]).not.toHaveProperty("automatic");
    await client.client.call("schedules.runNow", { id });
    expect((await timeline(client, session)).filter((item) => "automaticId" in item)).toMatchObject(
      [{ kind: "user", automatic: "schedule", automaticId: id }],
    );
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
      expect(await refusal(client.client.call(method, { id }))).toMatchObject({
        code: "not_found",
      });
  });

  test("a new session keeps its schedule and waits for the person to answer trust", async () => {
    const path = join(root, "untrusted");
    mkdirSync(path);
    writeFileSync(join(path, "AGENTS.md"), "Whistle while you work.");
    const untrusted = (await client.client.call("projects.add", { path })).project.id;
    const {
      schedule: { id },
    } = await client.client.call("schedules.create", {
      name: "Review",
      enabled: true,
      prompt: "default",
      trigger: { kind: "time", time: { kind: "every", minutes: 60 } },
      target: { kind: "new", project: untrusted, agent: "fake" },
    });
    await client.client.call("schedules.runNow", { id });
    const session = await vi.waitFor(
      async () => {
        const { runs } = await client.client.call("schedules.runs", { id });
        expect(runs[0]?.outcome).toBe("started");
        return runs[0]!.session!;
      },
      { timeout: 30000, interval: 10 },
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
  });

  test("a schedule with a 16 KiB check keeps a small summary through a directory reset and catch-up", async () => {
    const session = await startSession(client, "fake", project);
    const cursor = await client.client.call("directory.subscribe", {});
    const file = join(folder, "large-check");
    writeFileSync(file, "#".repeat(16384));
    const { schedule } = await client.client.call("schedules.create", {
      name: "Check",
      enabled: false,
      script: readFileSync(file, "utf8"),
      prompt: "Check",
      trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
      target: { kind: "self", session },
    });
    for (const params of [{}, { cursor: { epoch: cursor.epoch, seq: cursor.seq } }]) {
      const result = await client.client.call("directory.subscribe", params);
      expect(result.reset).toBe(!("cursor" in params));
      const summaries = result.entities.filter(
        (entity) => entity.kind === "schedule" && entity.id === schedule.id,
      );
      expect(summaries).toHaveLength(1);
      expect(Buffer.byteLength(JSON.stringify(summaries[0]))).toBeLessThan(256);
      expect(Object.keys(summaries[0]!.data).sort()).toEqual([
        "enabled",
        "lastRun",
        "nextDueAt",
        "updatedAt",
      ]);
    }
  });

  test("the socket exposes exact script bytes, refuses mixed approval, and records no work without a turn", async () => {
    const session = await startSession(client, "fake", project);
    const file = join(folder, "check");
    writeFileSync(file, "printf nothing; exit 1\n# 🐋\r\n");
    const script = readFileSync(file, "utf8");
    const input = {
      name: "Review",
      enabled: false,
      trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
      target: { kind: "self", session },
      prompt: "Review this",
      script,
      check: { approved: false },
    } as const;
    const { schedule } = await client.client.call("schedules.create", input);
    const { id, check } = schedule;
    expect(check).toMatchObject({ approved: true, script });
    const approve = { id, approveScript: true, scriptSha256: check!.sha256 } as const;
    const mixed = { ...approve, name: "Change" };
    expect(await refusal(client.client.call("schedules.update", mixed))).toMatchObject({
      code: "invalid_params",
    });
    expect(await client.client.call("schedules.get", { id })).toEqual({ schedule });
    await client.client.call("schedules.runNow", { id });
    await vi.waitFor(
      async () => {
        expect((await client.client.call("schedules.runs", { id })).runs).toMatchObject([
          { outcome: "no-work", checkExit: 1 },
        ]);
      },
      { timeout: 10000, interval: 10 },
    );
    expect(await timeline(client, session)).toHaveLength(0);
    await client.client.call("schedules.update", { id, script: null });
    expect(await refusal(client.client.call("schedules.update", approve))).toMatchObject({
      code: "conflict",
    });
  });
});

describe("check recovery", () => {
  useSessionServers();

  test.each(["shell", "worker"])(
    "only the retry acts after a crash leaves the %s running",
    async (survivor) => {
      const action = `while [ -d "$PWD" ] && [ ! -e gate ]; do sleep 0.02; done
echo "$run" >> actions`;
      const server = await start("worktree-cleanup", { SHELL: "/bin/sh" });
      const client = await connect();
      const session = await startSession(client);
      const { schedule } = await client.client.call("schedules.create", {
        name: "Tide",
        enabled: true,
        prompt: "silent",
        trigger: { kind: "time", time: { kind: "once", at: new TestClock().now() + 60_000 } },
        target: { kind: "self", session },
        script: `if [ -e first ]; then run=retry; else run=first; fi
if [ "$run" = first ] && [ "${survivor}" = worker ]; then
  echo $$ > leader
  run=first sh -c '${action}' &
  echo $! > first
  while [ -d "$PWD" ] && [ ! -e leave ]; do sleep 0.02; done
  exit 0
fi
echo $$ > "$run"
${action}
echo found`,
      });
      writeFileSync(join(home, "advance"), "60000");
      await client.client.call("ping", {});
      await expect.poll(() => readdirSync(folder), { timeout: 10000 }).toContain("first");
      server.child.kill("SIGKILL");
      await server.exited;
      if (survivor === "worker") {
        writeFileSync(join(folder, "leave"), "");
        await waitUntilGone(Number(readFileSync(join(folder, "leader"), "utf8")));
      }
      await start("worktree-cleanup", { SHELL: "/bin/sh" });
      const later = await connect();
      writeFileSync(join(home, "advance"), "60001");
      await later.client.call("ping", {});
      await expect.poll(() => readdirSync(folder), { timeout: 10000 }).toContain("retry");
      writeFileSync(join(folder, "gate"), "");
      await waitUntilGone(Number(readFileSync(join(folder, "first"), "utf8")));
      await expect
        .poll(async () => (await later.client.call("schedules.runs", { id: schedule.id })).runs, {
          timeout: 10000,
        })
        .toMatchObject([{ outcome: "sent", output: "found\n" }, { outcome: "interrupted" }]);
      expect(readFileSync(join(folder, "actions"), "utf8")).toBe("retry\n");
    },
  );
});
