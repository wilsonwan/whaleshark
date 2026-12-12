import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { GivenSecrets } from "./given-secrets.ts";
import { buildHandover, handoverOpening } from "./handover.ts";
import { SessionStore } from "./session-store.ts";
import { expect, test } from "vite-plus/test";
import {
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

useSessionServers();

test("the client sees the immutable switch before its directory update and reads it again after restart", async () => {
  const server = await start("switch-agent");
  const client = await connect();
  const session = await startSession(client);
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
  await start("switch-agent");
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

test.each(["pi", "opencode"])(
  "%s accepts a maximum escaped prompt without logging the record",
  async (agent) => {
    const server = await start("switch-agent");
    const session = await startSession(await connect());
    await stop(server);
    const db = new DatabaseSync(join(dataDir, "server.db"));
    try {
      const store = new SessionStore(db);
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
    } finally {
      db.close();
    }
    const running = await start("switch-agent");
    const client = await connect();
    await client.client.call("sessions.switchAgent", { session, agent });
    const item = (await timeline(client, session)).at(-1);
    expect(item?.kind === "agent-switch" && item.handover.length).toBe(60000);
    expect(await turn(client, session, "/" + "\0".repeat(99999))).toBe("done");
    await stop(running);
    const raw = readFileSync(join(dataDir, "logs", "agents.log"), "utf8");
    expect(raw).toContain(session);
    for (const log of [raw, running.stderr()]) {
      expect(log).not.toContain(handoverOpening);
      expect(log).not.toContain("x".repeat(100));
    }
  },
  60000,
);
