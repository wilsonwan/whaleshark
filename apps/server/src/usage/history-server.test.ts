import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vite-plus/test";
import {
  allowUsage,
  connect,
  addProject,
  refusal,
  dataDir,
  home,
  start,
  startSession,
  stop,
  turn,
  useSessionServers,
} from "../test-session-server.ts";
import { usageCacheName } from "./native-cache.ts";
import { saveWork } from "./test-saved-work.ts";

vi.setConfig({ testTimeout: 30_000 });

useSessionServers();

test("the server keeps allowed usage through startup and forgets it when the person says no", async () => {
  const now = Date.now();
  saveWork(home, now, ["claudecode"]);
  const query = { since: now - 1000, until: now + 1000, by: "model", scope: "all" } as const;
  const first = await start();
  const client = await connect();
  await allowUsage(client, "claudecode");
  const report = await client.client.call("usage.report", query);
  expect(report.totals).toMatchObject({ input: 7, output: 2, turns: 1 });
  await stop(first);

  const second = await start();
  const db = new DatabaseSync(join(dataDir, usageCacheName), { readOnly: true });
  try {
    const saved = db.prepare("SELECT agent FROM files");
    expect(saved.all()).toEqual([{ agent: "claudecode" }]);
    const next = await connect();
    expect(await next.client.call("usage.report", query)).toEqual(report);
    await next.client.call("settings.update", { usageSources: { claudecode: false } });
    expect(saved.all()).toEqual([]);
    expect((await next.client.call("usage.report", query)).totals.turns).toBe(0);
  } finally {
    db.close();
    await stop(second);
  }
});

test("archived sessions keep reported costs, past estimates follow the current overrides, and a turn names at most 31 models", async () => {
  const server = await start();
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
    cacheSavingsMicros: 0,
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
    totals: { reportedCostMicros: 75, estimatedCostMicros: 38, unpricedTokens: 0, priced: "mixed" },
  });
  expect(changed.rows[1]).toMatchObject({ priced: "estimated", estimatedCostMicros: 38 });
  await stop(server);
  const ahead = Date.now() + 730 * 86400000;
  const fast = await start("sessions", {
    NODE_OPTIONS: `--import=data:text/javascript,Date.now=()=>${ahead}`,
  });
  await stop(fast);
  const restarted = await start();
  const nextClient = await connect();
  const next = nextClient.client;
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

  const many = await startSession(nextClient, "fake", project);
  expect(await turn(nextClient, many, "usage-many-models")).toBe("done");
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    expect(
      db
        .prepare(
          "SELECT count(model) AS named,count(*) AS n,sum(input) AS tokens FROM usage WHERE session_id=?",
        )
        .get(many),
    ).toEqual({ named: 31, n: 32, tokens: 400 });
    const unnamed = db.prepare(
      "SELECT input FROM usage WHERE model IS NULL AND session_id=? ORDER BY id",
    );
    expect(unnamed.all(many)).toEqual([{ input: 90 }]);
    expect(await turn(nextClient, many, "usage-bad-model")).toBe("done");
    expect(unnamed.all(many)).toEqual([{ input: 90 }, { input: 10 }]);
    await restarted.waitForLog(/an invalid usage model/);
  } finally {
    db.close();
  }
});

test("Claude Code resumes after a restart from the last accepted totals, even with its older turns pruned, and keeps the unrounded costs", async () => {
  const server = await start();
  const client = await connect();
  const project = await addProject(client);
  const resumed = await startSession(client, "claudecode", project);
  const first = await startSession(client, "claudecode", project);
  const second = await startSession(client, "claudecode", project);
  // An answer first: without one there is no conversation to resume.
  for (const session of [resumed, first, second])
    expect(await turn(client, session, "mode")).toBe("done");
  expect(await turn(client, resumed, "usage-10")).toBe("done");
  expect(await turn(client, resumed, "usage-12")).toBe("done");
  for (const session of [first, second])
    expect(await turn(client, session, "usage-fractions")).toBe("done");
  expect(await turn(client, first, "usage-fractions-next")).toBe("done");
  await stop(server);
  const db = new DatabaseSync(join(dataDir, "server.db"), { timeout: 5000 });
  try {
    db.prepare("UPDATE usage SET at=1 WHERE id=(SELECT min(id) FROM usage WHERE session_id=?)").run(
      resumed,
    );
    await start();
    const count = db.prepare("SELECT count(*) AS n FROM usage WHERE session_id=?");
    expect(count.get(resumed)).toEqual({ n: 1 });
    const back = await connect();
    expect(await turn(back, resumed, "usage-13")).toBe("done");
    expect(
      db
        .prepare("SELECT input,cost_micros FROM usage WHERE session_id=? ORDER BY id DESC LIMIT 1")
        .get(resumed),
    ).toEqual({ input: 1, cost_micros: 1 });
    expect(await turn(back, second, "usage-fractions-next")).toBe("done");
    const rows = db.prepare(
      `SELECT model,output,cost_micros FROM usage u WHERE session_id=?
        AND turn_seq=(SELECT max(turn_seq) FROM usage WHERE session_id=u.session_id) ORDER BY id`,
    );
    expect(rows.all(first)).toEqual([{ model: "first", output: 1, cost_micros: 3 }]);
    expect(rows.all(second)).toEqual(rows.all(first));
  } finally {
    db.close();
  }
});
