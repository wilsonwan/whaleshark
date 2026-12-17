import { mkdirSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  addProject,
  connect,
  dataDir,
  entityData,
  home,
  known,
  refusal,
  root,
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

function report({ client }: ProtocolClient, project?: string) {
  const now = Date.now();
  return client.call("usage.report", {
    by: "model",
    agent: "pi",
    since: now - 86400000,
    until: now + 86400000,
    ...(project && { project }),
  });
}

async function projectIn({ client }: ProtocolClient, name: string) {
  const path = join(root, name);
  mkdirSync(path);
  const { id } = (await client.call("projects.add", { path })).project;
  await client.call("projects.setTrust", { project: id, trust: "trusted" });
  return id;
}

const unit = { input: 10, output: 4, cacheRead: 2, cacheWrite: 1 };
const twice = { input: 20, output: 8, cacheRead: 4, cacheWrite: 2 };

test("cut turns count once after restart whether their figures were saved, and a model switch attributes only separable work", async () => {
  const server = await start("pi");
  const client = await connect();
  const savedProject = await addProject(client);
  const saved = await startSession(client, "pi", savedProject);
  const unsavedProject = await projectIn(client, "unsaved");
  const unsaved = await startSession(client, "pi", unsavedProject);
  expect(await turn(client, saved, "usage-resume")).toBe("done");
  await client.client.call("sessions.send", { session: unsaved, text: "usage hold" });
  await waitForAgentItem(client, unsaved);
  await stop(server);
  const db = new DatabaseSync(join(dataDir, "server.db"));
  db.prepare("UPDATE sessions SET state = 'working' WHERE id = ?").run(saved);
  db.prepare("UPDATE usage SET at = NULL WHERE session_id = ?").run(saved);
  db.close();
  await start("pi");
  const next = await connect();
  for (const session of [saved, unsaved])
    expect(known(await timeline(next, session)).at(-1)).toMatchObject({ outcome: "interrupted" });
  expect((await report(next, savedProject)).totals.turns).toBe(1);
  expect((await report(next, unsavedProject)).totals.turns).toBe(0);
  expect(await turn(next, saved, "usage-resume")).toBe("done");
  expect((await report(next, savedProject)).totals).toMatchObject({
    ...twice,
    turns: 2,
    reportedCostMicros: 6,
  });
  await next.client.call("sessions.setModel", {
    session: unsaved,
    model: "other/reason/v2",
    thinkingLevel: "high",
  });
  expect(await turn(next, unsaved, "usage-resume")).toBe("done");
  expect((await report(next, unsavedProject)).rows).toMatchObject([
    { model: null, ...twice, turns: 1, reportedCostMicros: 6 },
  ]);
  expect(await turn(next, unsaved, "usage-resume")).toBe("done");
  expect((await report(next, unsavedProject)).rows).toContainEqual(
    expect.objectContaining({ model: "other/reason/v2", input: 10 }),
  );
});

test("Pi reports several steps as one turn, a switch, compaction and a quota error, and a replacement keeps its own baseline across restarts", async () => {
  const first = await start("pi");
  const client = await connect();
  const stepsProject = await projectIn(client, "steps");
  const session = await startSession(client, "pi", stepsProject);
  const replacedProject = await projectIn(client, "replaced");
  const replaced = await startSession(client, "pi", replacedProject);
  const peer = client.client;
  expect((await peer.call("usage.limits", {})).agents).toMatchObject([
    { agent: "pi", state: "missing", limits: null, spendReset: false },
  ]);
  expect(await refusal(peer.call("usage.spendReset", { agent: "pi" }))).toMatchObject({
    code: "unsupported",
  });
  await peer.call("settings.update", { continueAfterLimit: true, snoozeUntilLimit: true });
  expect(await turn(client, session, "usage")).toBe("done");
  expect((await report(client, stepsProject)).rows).toMatchObject([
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
  expect((await report(client, stepsProject)).rows[1]).toMatchObject({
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
  expect(await report(client, stepsProject)).toMatchObject({
    totals: { turns: 3, input: 40, reportedCostMicros: 12 },
    rows: [
      { model: "example/vision", ...twice, turns: 1, reportedCostMicros: 6 },
      { model: "other/reason/v2", ...twice, turns: 2, reportedCostMicros: 6 },
    ],
  });

  expect(await turn(client, replaced, "usage")).toBe("done");
  await stop(first);
  rmSync(join(home, "pi-sessions"), { recursive: true });
  const second = await start("pi");
  const replacement = await connect();
  expect(await turn(replacement, replaced, "usage")).toBe("error");
  expect(await turn(replacement, replaced, "usage invalid")).toBe("done");
  await stop(second);
  await start("pi");
  const next = await connect();
  expect(await turn(next, replaced, "usage-resume")).toBe("done");
  expect((await report(next, replacedProject)).totals).toMatchObject({
    input: 40,
    turns: 2,
    reportedCostMicros: 12,
  });
});
