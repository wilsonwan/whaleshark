import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  connect,
  dataDir,
  entityData,
  home,
  known,
  refusal,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForState,
} from "../apps/server/src/test-session-server.ts";
import type { ProtocolClient } from "../apps/server/src/test-support.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

function report({ client }: ProtocolClient) {
  const now = Date.now();
  return client.call("usage.report", {
    by: "model",
    agent: "pi",
    since: now - 86400000,
    until: now + 86400000,
  });
}

const unit = { input: 10, output: 4, cacheRead: 2, cacheWrite: 1 };
const twice = { input: 20, output: 8, cacheRead: 4, cacheWrite: 2 };

test("Pi reports several steps as one turn, then a switch, compaction and quota error", async () => {
  await start("pi");
  const client = await connect();
  const session = await startSession(client, "pi");
  const peer = client.client;
  expect((await peer.call("usage.limits", {})).agents).toMatchObject([
    { agent: "pi", state: "missing", limits: null, spendReset: false },
  ]);
  expect(await refusal(peer.call("usage.spendReset", { agent: "pi" }))).toMatchObject({
    code: "unsupported",
  });
  await peer.call("settings.update", { continueAfterLimit: true, snoozeUntilLimit: true });
  expect(await turn(client, session, "usage")).toBe("done");
  expect((await report(client)).rows).toMatchObject([
    { model: "example/vision", ...twice, turns: 1, reportedCostMicros: 6, priced: "reported" },
  ]);
  await peer.call("sessions.setModel", {
    session,
    model: "other/reason/v2",
    thinkingLevel: "high",
  });
  const from = client.events.length;
  await peer.call("sessions.compact", { session });
  await waitForState(client, session, "done", from);
  expect((await report(client)).rows[1]).toMatchObject({
    model: "other/reason/v2",
    ...unit,
    reportedCostMicros: 3,
  });
  expect(await turn(client, session, "usage fail")).toBe("error");
  expect((await entityData(client, "session", session)).limitWait).toBeNull();
  const end = known(await timeline(client, session)).at(-1);
  expect(end).toMatchObject({
    kind: "turn-end",
    outcome: "failed",
    error: expect.stringContaining("Quota"),
  });
  expect(end).not.toHaveProperty("limit");
  expect(await report(client)).toMatchObject({
    totals: { turns: 3, input: 40, reportedCostMicros: 12 },
    rows: [
      { model: "example/vision", ...twice, turns: 1, reportedCostMicros: 6 },
      { model: "other/reason/v2", ...twice, turns: 2, reportedCostMicros: 6 },
    ],
  });
});

test.each([false, true])(
  "a cut turn counts once after restart with figures saved = %s",
  async (saved) => {
    const server = await start("pi");
    const client = await connect();
    const session = await startSession(client, "pi");
    if (saved) expect(await turn(client, session, "usage-resume")).toBe("done");
    else {
      await client.client.call("sessions.send", { session, text: "usage hold" });
      await waitForAgentItem(client, session);
    }
    await stop(server);
    if (saved) {
      const db = new DatabaseSync(join(dataDir, "server.db"));
      db.exec("UPDATE sessions SET state = 'working'; UPDATE usage SET at = NULL");
      db.close();
    }
    await start("pi");
    const next = await connect();
    expect(known(await timeline(next, session)).at(-1)).toMatchObject({ outcome: "interrupted" });
    expect((await report(next)).totals.turns).toBe(saved ? 1 : 0);
    expect(await turn(next, session, "usage-resume")).toBe("done");
    expect((await report(next)).totals).toMatchObject({
      ...twice,
      turns: saved ? 2 : 1,
      reportedCostMicros: 6,
    });
  },
);

test("a replacement keeps its own baseline even when its first reading fails before restart", async () => {
  const first = await start("pi");
  const client = await connect();
  const session = await startSession(client, "pi");
  expect(await turn(client, session, "usage")).toBe("done");
  await stop(first);
  rmSync(join(home, "pi-sessions"), { recursive: true });
  const second = await start("pi");
  const replacement = await connect();
  expect(await turn(replacement, session, "usage")).toBe("error");
  expect(await turn(replacement, session, "usage invalid")).toBe("done");
  await stop(second);
  await start("pi");
  const next = await connect();
  expect(await turn(next, session, "usage-resume")).toBe("done");
  expect((await report(next)).totals).toMatchObject({
    input: 40,
    turns: 2,
    reportedCostMicros: 12,
  });
});

test("a model switch after restarting a cut turn attributes only separable work", async () => {
  const server = await start("pi");
  const client = await connect();
  const session = await startSession(client, "pi");
  await client.client.call("sessions.send", { session, text: "usage hold" });
  await waitForAgentItem(client, session);
  await stop(server);
  await start("pi");
  const next = await connect();
  await next.client.call("sessions.setModel", {
    session,
    model: "other/reason/v2",
    thinkingLevel: "high",
  });
  expect(await turn(next, session, "usage-resume")).toBe("done");
  expect((await report(next)).rows).toMatchObject([
    { model: null, ...twice, turns: 1, reportedCostMicros: 6 },
  ]);
  expect(await turn(next, session, "usage-resume")).toBe("done");
  expect((await report(next)).rows).toContainEqual(
    expect.objectContaining({ model: "other/reason/v2", input: 10 }),
  );
});
