import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { GivenSecrets } from "./given-secrets.ts";
import { buildHandover, handoverOpening } from "./handover.ts";
import { SessionStore } from "./session-store.ts";
import { beforeAll, expect, test } from "vite-plus/test";
import {
  addProject,
  connect,
  dataDir,
  entityData,
  refusal,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
} from "./test-session-server.ts";
import type { ServerProcess } from "./test-support.ts";

useSessionServers("all");

let server: ServerProcess;
let project: string;

beforeAll(async () => {
  server = await start("switch-agent");
  project = await addProject(await connect());
});

test("the client sees the immutable switch before its directory update and reads it again after restart", async () => {
  const client = await connect();
  const session = await startSession(client, "fake", project);
  await client.client.call("timeline.subscribe", { session });
  const from = client.events.length;
  expect(await client.client.call("sessions.switchAgent", { session, agent: "other" })).toEqual({});
  expect(client.events.slice(from).map((event) => event.name)).toEqual([
    "timeline.changed",
    "directory.changed",
  ]);
  const items = await timeline(client, session);
  expect(items).toMatchObject([
    { kind: "agent-switch", from: { id: "fake" }, to: { id: "other", name: "Other agent" } },
  ]);
  await stop(server);
  server = await start("switch-agent");
  const next = await connect();
  expect(await entityData(next, "session", session)).toMatchObject({
    agent: "other",
    state: "idle",
  });
  expect(await timeline(next, session)).toEqual(items);
  expect(await refusal(next.client.call("sessions.compact", { session }))).toMatchObject({
    code: "invalid_params",
  });
  expect(await turn(next, session, "hello")).toBe("done");
  expect((await timeline(next, session)).filter((i) => i.kind === "user")).toMatchObject([
    { text: "hello" },
  ]);
}, 60000);

test("pi and opencode each accept a maximum escaped prompt without logging the record", async () => {
  const agents = ["pi", "opencode"];
  const client = await connect();
  const sessions: string[] = [];
  for (const _ of agents) sessions.push(await startSession(client, "fake", project));
  await stop(server);
  const db = new DatabaseSync(join(dataDir, "server.db"), { timeout: 5000 });
  try {
    const store = new SessionStore(db);
    for (const session of sessions) {
      const insert = (seq: number, text: string) => {
        const fields = { id: "message" + seq, seq, rev: seq, time: 1 };
        store.insertItem(session, {
          ...fields,
          open: false,
          body: JSON.stringify({ ...fields, kind: "user", text }),
        });
      };
      for (let seq = 1; seq <= 14; seq++) insert(seq, "x".repeat(4000));
      const used = buildHandover(store, session, new GivenSecrets()).handover.length;
      insert(15, "y".repeat(60000 - used - '["Message","user","",""]\n'.length));
      db.prepare("UPDATE sessions SET seq=15, state='done' WHERE id=?").run(session);
    }
  } finally {
    db.close();
  }
  server = await start("switch-agent");
  const next = await connect();
  for (const [index, agent] of agents.entries()) {
    const session = sessions[index] as string;
    await next.client.call("sessions.switchAgent", { session, agent });
    const item = (await timeline(next, session)).at(-1);
    expect(item?.kind === "agent-switch" && item.handover.length, agent).toBe(60000);
    expect(await turn(next, session, "/" + "\0".repeat(99999)), agent).toBe("done");
  }
  await stop(server);
  const raw = readFileSync(join(dataDir, "logs", "agents.log"), "utf8");
  for (const session of sessions) expect(raw).toContain(session);
  for (const log of [raw, server.stderr()]) {
    expect(log).not.toContain(handoverOpening);
    expect(log).not.toContain("x".repeat(100));
  }
}, 60000);
