import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { QueueEntry, SessionQueue, TimelineItem } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { latestVersion, migrations } from "./migrations.ts";
import {
  addProject,
  agentPids,
  connect,
  dataDir,
  entityData,
  folder,
  known,
  waitForTimeline,
  waitForEmptyQueue,
  start,
  startSession,
  states,
  stop,
  timeline,
  useSessionServers,
  waitForState,
} from "./test-session-server.ts";
import { withTimeout, type ProtocolClient, type ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 90_000 });

const send = (
  client: ProtocolClient,
  session: string,
  text: string,
  delivery?: "start" | "queue" | "steer",
) =>
  client.client.call(
    "sessions.send",
    delivery === undefined ? { session, text } : { session, text, delivery },
  );

const queueOf = async (client: ProtocolClient, session: string): Promise<QueueEntry[]> =>
  (await client.client.call("sessions.queue", { session })).entries;

function queueChanges(client: ProtocolClient, session: string, from = 0): SessionQueue[] {
  return client.events
    .slice(from)
    .flatMap((event) =>
      event.name === "directory.changed"
        ? event.data.entities.flatMap((entity) =>
            entity.kind === "session" && entity.id === session && entity.data.queue
              ? [entity.data.queue]
              : [],
          )
        : [],
    );
}

const items = async (client: ProtocolClient, session: string) =>
  known(await timeline(client, session));

const userTexts = (list: TimelineItem[]) =>
  known(list).flatMap((item) => (item.kind === "user" ? [item.text] : []));

const waitForItem = (
  client: ProtocolClient,
  session: string,
  match: (item: ReturnType<typeof known>[number]) => boolean,
  what: string,
) =>
  waitForTimeline(
    session,
    async () => {
      const list = await items(client, session);
      return list.some(match) ? list : undefined;
    },
    60000,
    () => `Timed out waiting for ${what}`,
  );

describe("one server", () => {
  useSessionServers("all");

  let server: ServerProcess | undefined;
  let project = "";
  const open: ProtocolClient[] = [];

  afterEach(() => {
    for (const client of open.splice(0)) client.close();
  });

  async function shared(): Promise<ServerProcess> {
    if (!server) {
      server = await start();
      project = await addProject(await connect());
    }
    return server;
  }

  async function client(): Promise<ProtocolClient> {
    const connected = await connect();
    open.push(connected);
    return connected;
  }

  async function begin(): Promise<{
    server: ServerProcess;
    client: ProtocolClient;
    session: string;
  }> {
    const running = await shared();
    const connected = await client();
    return {
      server: running,
      client: connected,
      session: await startSession(connected, "fake", project),
    };
  }

  test("three follow-ups queued during slow wait when it is stopped, and run in order, one turn each, after the next turn that ends normally", async () => {
    const { server, client, session } = await begin();
    await send(client, session, "slow");
    for (const word of ["first", "second", "third"]) {
      await send(client, session, `silent ${word}`, "queue");
    }
    expect((await queueOf(client, session)).map((entry) => entry.kind)).toEqual([
      "follow-up",
      "follow-up",
      "follow-up",
    ]);
    await client.client.call("sessions.stop", { session });
    expect((await entityData(client, "session", session)).state).toBe("stopped");
    expect((await queueOf(client, session)).map((entry) => entry.text)).toEqual([
      "silent first",
      "silent second",
      "silent third",
    ]);
    expect(server.stderr()).not.toContain(`of session ${session} as a new turn`);
    const from = client.events.length;
    await send(client, session, "default");
    await waitForEmptyQueue(client, session);
    expect(userTexts(await items(client, session))).toEqual([
      "slow",
      "default",
      "silent first",
      "silent second",
      "silent third",
    ]);
    expect(states(client, session, from)).toEqual([
      "working",
      "done",
      "working",
      "done",
      "working",
      "done",
      "working",
      "done",
    ]);
    expect(server.stderr()).not.toContain("silent first");
  });

  test("a steer during late-steer is taken by the agent process and answered before the turn ends", async () => {
    const { client, session } = await begin();
    const from = client.events.length;
    await send(client, session, "late-steer");
    await waitForItem(client, session, (item) => item.kind === "agent", "late-steer's message");
    await send(client, session, "One more thing", "steer");
    await waitForEmptyQueue(client, session);
    const list = await items(client, session);
    expect(list.map((item) => item.kind)).toEqual(["user", "agent", "user", "agent"]);
    expect(userTexts(list)).toEqual(["late-steer", "One more thing"]);
    expect(list.at(-1)).toMatchObject({ text: "Steered: One more thing" });
    expect(queueChanges(client, session, from).map((queue) => queue.count)).toEqual(
      expect.arrayContaining([1, 0]),
    );
  });

  test("an agent process that crashes during a turn fails the turn, and the follow-up waits", async () => {
    const { server, client, session } = await begin();
    await send(client, session, "slow");
    await send(client, session, "silent later", "queue");
    await waitForItem(client, session, (item) => item.kind === "agent", "slow's message");
    const [pid] = agentPids(server, session);
    process.kill(pid as number, "SIGKILL");
    await waitForState(client, session, "error");
    expect((await queueOf(client, session)).map(({ kind, text }) => ({ kind, text }))).toEqual([
      { kind: "follow-up", text: "silent later" },
    ]);
    expect(server.stderr()).not.toContain(`of session ${session} as a new turn`);
  });

  test("a turn that ends normally with no client connected drains the queue, and a client that connects later sees the turns that ran", async () => {
    const { client: first, session } = await begin();
    await send(first, session, "default");
    await send(first, session, "silent one", "queue");
    await send(first, session, "silent two", "queue");
    first.close();
    const later = await client();
    await waitForEmptyQueue(later, session);
    expect(userTexts(await items(later, session))).toEqual(["default", "silent one", "silent two"]);
  });

  test("a follow-up queued by one connection is seen by another through the directory's queue version and sessions.queue", async () => {
    const { client: one, session } = await begin();
    const two = await client();
    await one.client.call("sessions.rename", { session, title: "Queue visibility" });
    await send(one, session, "slow");
    await waitForItem(one, session, (item) => item.kind === "agent", "slow's message");
    await send(one, session, "silent later", "queue");
    const changes = await two.waitForChange(
      () => {
        const seen = queueChanges(two, session);
        return seen.some((queue) => queue.count > 0) ? seen : undefined;
      },
      60000,
      () => "The other connection did not see the queue change",
    );
    expect(changes.filter((queue) => queue.count > 0)).toEqual([{ count: 1, version: 1 }]);
    expect(await queueOf(two, session)).toEqual(await queueOf(one, session));
    expect((await queueOf(two, session))[0]).toMatchObject({
      kind: "follow-up",
      text: "silent later",
    });
    await one.client.call("sessions.stop", { session });
  });
});

describe("a server of its own", () => {
  useSessionServers();

  test("a server killed during a turn with an untaken steer and two follow-ups: at the next start the turn is interrupted, the steer is first as a follow-up, and nothing runs until the user sends", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
    await send(client, session, "slow");
    await send(client, session, "silent one", "queue");
    await send(client, session, "silent steer", "steer");
    await send(client, session, "silent two", "queue");
    server.child.kill("SIGKILL");
    await withTimeout(server.exited, 10_000, "the server to exit");
    const next = await start();
    const later = await connect();
    expect((await entityData(later, "session", session)).state).toBe("stopped");
    expect((await queueOf(later, session)).map(({ kind, text }) => ({ kind, text }))).toEqual([
      { kind: "follow-up", text: "silent steer" },
      { kind: "follow-up", text: "silent one" },
      { kind: "follow-up", text: "silent two" },
    ]);
    expect((await items(later, session)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "interrupted",
    });
    expect(next.stderr()).toMatch(/back into a follow-up: the agent did not take it/);
    expect(agentPids(next, session)).toEqual([]);
    await send(later, session, "silent now");
    await waitForEmptyQueue(later, session);
    expect(userTexts(await items(later, session))).toEqual([
      "slow",
      "silent now",
      "silent steer",
      "silent one",
      "silent two",
    ]);
  });

  test("migration 7: a database at version 6 is backed up and migrated to version 7, and every session has an empty queue", async () => {
    const old = await start("real-six");
    await stop(old);
    const project = "4c1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    const session = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const dbPath = join(dataDir, "server.db");
    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(6);
    db.prepare(
      "INSERT INTO projects (id, name, path, trust) VALUES (?, 'project', ?, 'trusted')",
    ).run(project, folder);
    db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES (?, ?, 'fake', '', 'done', 1, 1, 0)",
    ).run(session, project);
    db.close();

    const server = await start();
    expect(server.stderr()).toContain("Running migration 7: add the follow-up queue");
    const backups = readdirSync(join(dataDir, "backups"));
    expect(backups).toEqual([expect.stringMatching(/^server-v6-\d{8}T\d{6}Z\.db$/)]);
    const backup = new DatabaseSync(join(dataDir, "backups", backups[0] ?? ""), { readOnly: true });
    expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(6);
    backup.close();

    const client = await connect();
    expect((await entityData(client, "session", session)).queue).toEqual({ count: 0, version: 0 });
    expect(await queueOf(client, session)).toEqual([]);
    const migrated = new DatabaseSync(dbPath, { readOnly: true });
    expect(migrated.prepare("PRAGMA user_version").get()?.user_version).toBe(
      latestVersion(migrations),
    );
    expect(migrated.prepare("SELECT count(*) AS count FROM queue_entries").get()?.count).toBe(0);
    migrated.close();
  });
});
