import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, test } from "vite-plus/test";
import { latestVersion, migrations } from "../migrations.ts";
import {
  connect,
  addProject,
  refusal,
  dataDir,
  start,
  startSession,
  stop,
  turn,
  useSessionServers,
} from "../test-session-server.ts";

useSessionServers();

describe("upgrading a version 14 database", () => {
  beforeEach(async () => {
    await stop(await start("real-fourteen"));
  });

  test("migration 15 backs up version 14 and starts with an empty usage history", async () => {
    const server = await start();
    const backups = readdirSync(join(dataDir, "backups"));
    expect(backups).toEqual([expect.stringMatching(/^server-v14-\d{8}T\d{6}Z\.db$/)]);
    const backup = new DatabaseSync(join(dataDir, "backups", backups[0]!), { readOnly: true });
    expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(14);
    backup.close();
    const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
    try {
      expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(latestVersion(migrations));
      expect(db.prepare("SELECT * FROM usage").all()).toEqual([]);
      const client = await connect();
      const session = await startSession(client);
      expect(await turn(client, session, "usage-many-models")).toBe("done");
      expect(
        db
          .prepare("SELECT count(model) AS named,count(*) AS n,sum(input) AS tokens FROM usage")
          .get(),
      ).toEqual({ named: 31, n: 32, tokens: 400 });
      expect(db.prepare("SELECT input FROM usage WHERE model IS NULL").get()).toEqual({
        input: 90,
      });
      expect(await turn(client, session, "usage-bad-model")).toBe("done");
      expect(db.prepare("SELECT input FROM usage WHERE model IS NULL ORDER BY id").all()).toEqual([
        { input: 90 },
        { input: 10 },
      ]);
      await server.waitForLog(/an invalid usage model/);
    } finally {
      db.close();
    }
  });
});

describe("usage across restarts", () => {
  let server: Awaited<ReturnType<typeof start>>;
  beforeEach(async () => {
    server = await start();
  });

  test("archived sessions keep reported costs and past estimates follow the current overrides", async () => {
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, "fake", project);
    const range = { since: Date.now(), until: Date.now() + 86400000, project };
    expect(await turn(client, session, "usage")).toBe("done");
    await client.client.call("sessions.rename", { session, title: "First" });
    await client.client.call("sessions.archive", { session, archived: true });
    const byModel = () => client.client.call("usage.report", { ...range, by: "model" });
    const first = await byModel();
    expect(first.totals).toEqual({
      input: 20,
      output: 8,
      cacheRead: 4,
      cacheWrite: 2,
      turns: 1,
      reportedCostMicros: 75,
      estimatedCostMicros: 0,
      unpricedTokens: 17,
      cacheHitRate: 1 / 6,
      priced: "mixed",
    });
    expect(first.rows).toMatchObject([
      { model: "fake-large", priced: "reported" },
      { model: "fake-small", priced: "unpriced" },
    ]);
    const price = {
      agent: null,
      model: "FAKE-small",
      input: 1,
      output: 2,
      cacheRead: 3,
      cacheWrite: 4,
    };
    const overrides = [
      price,
      { ...price, model: "fake-large" },
      { ...price, agent: "fake", input: 2 },
    ];
    await client.client.call("settings.update", { priceOverrides: overrides });
    const changed = await byModel();
    expect(changed).toMatchObject({
      overridden: 3,
      pricesAsOf: expect.any(String),
      totals: {
        reportedCostMicros: 75,
        estimatedCostMicros: 38,
        unpricedTokens: 0,
        priced: "mixed",
      },
    });
    expect(changed.rows[1]).toMatchObject({ priced: "estimated", estimatedCostMicros: 38 });
    await stop(server);
    await start();
    const next = (await connect()).client;
    expect((await next.call("usage.report", { ...range, by: "session" })).rows).toEqual([
      { ...changed.totals, session, title: "First", agent: "fake" },
    ]);
    expect((await next.call("usage.report", { ...range, by: "project" })).rows).toEqual([
      { ...changed.totals, project, name: "project" },
    ]);
    await next.call("settings.update", { priceOverrides: [] });
    expect(await next.call("usage.report", { ...range, by: "model" })).toEqual(first);
    expect(
      await refusal(next.call("usage.report", { ...range, by: "model", project: "absent" })),
    ).toMatchObject({ code: "not_found" });
    expect(
      await refusal(next.call("usage.report", { ...range, by: "model", since: 0 })),
    ).toMatchObject({ code: "invalid_params" });
  });
});

test.each([
  { before: "usage-2", after: "usage-3", input: 1, cost: 1 },
  { before: "usage-12", after: "usage-13", input: 1, cost: 1 },
  { before: "usage-zero", after: "usage-less-cost", input: 11, cost: 5 },
])(
  "Claude Code resumes after $before from the last accepted totals",
  async ({ before, after, input, cost }) => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client, "claudecode");
    expect(await turn(client, session, "usage-10")).toBe("done");
    expect(await turn(client, session, before)).toBe("done");
    await stop(server);
    const db = new DatabaseSync(join(dataDir, "server.db"));
    try {
      if (before === "usage-12") db.exec("UPDATE usage SET at=1 WHERE turn_seq=1");
      await start();
      if (before === "usage-12")
        expect(db.prepare("SELECT count(*) AS n FROM usage").get()).toEqual({ n: 1 });
      expect(await turn(await connect(), session, after)).toBe("done");
      expect(
        db.prepare("SELECT input,cost_micros FROM usage ORDER BY id DESC LIMIT 1").get(),
      ).toEqual({ input, cost_micros: cost });
    } finally {
      db.close();
    }
  },
  30000,
);

test("a resume keeps the unrounded costs before the split, including the unchanged model", async () => {
  const server = await start();
  const client = await connect();
  const project = await addProject(client);
  const first = await startSession(client, "claudecode", project);
  const second = await startSession(client, "claudecode", project);
  for (const session of [first, second])
    expect(await turn(client, session, "usage-fractions")).toBe("done");
  expect(await turn(client, first, "usage-fractions-next")).toBe("done");
  await stop(server);
  await start();
  expect(await turn(await connect(), second, "usage-fractions-next")).toBe("done");
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    const rows = db.prepare(
      "SELECT model,output,cost_micros FROM usage WHERE session_id=? AND turn_seq>1 ORDER BY id",
    );
    expect(rows.all(first)).toEqual([{ model: "first", output: 1, cost_micros: 3 }]);
    expect(rows.all(second)).toEqual(rows.all(first));
  } finally {
    db.close();
  }
}, 30000);
