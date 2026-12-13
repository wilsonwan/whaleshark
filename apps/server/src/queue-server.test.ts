import { callFailure } from "./test-support.ts";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { QueueEntry, SessionQueue, SessionState, TimelineItem } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { latestVersion, migrations } from "./migrations.ts";
import { fakeAuthor } from "./fake-scripts.ts";
import { fewQueued } from "./test-setups.ts";
import {
  addProject,
  agentPids,
  connect,
  dataDir,
  entityData,
  folder,
  known,
  refusal,
  sleep,
  start,
  startSession,
  states,
  stop,
  timeline,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "./test-session-server.ts";
import { withTimeout, type ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 90_000 });

useSessionServers();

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

async function until<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  what: string,
  timeoutMs = 60_000,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await sleep(20);
  }
}

const settledAndEmpty = (client: ProtocolClient, session: string, state: SessionState = "done") =>
  until(
    () => entityData(client, "session", session),
    (data) => data.state === state && data.queue?.count === 0,
    `session ${session} to be ${state} with an empty queue`,
  );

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
  until(
    () => items(client, session),
    (list) => list.some(match),
    what,
  );

const isTool = (item: ReturnType<typeof known>[number]) => item.kind === "tool";

describe("sending during a turn", () => {
  test("a queue send to an idle session starts a turn and leaves the queue empty", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    await send(client, session, "silent", "queue");
    await waitForState(client, session, "done");
    expect(await queueOf(client, session)).toEqual([]);
    expect((await entityData(client, "session", session)).queue).toEqual({ count: 0, version: 0 });
    expect(userTexts(await items(client, session))).toEqual(["silent"]);
  });

  test("three follow-ups queued during slow wait when it is stopped, and run in order, one turn each, after the next turn that ends normally", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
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
    expect(server.stderr()).not.toContain("as a new turn");
    const from = client.events.length;
    await send(client, session, "default");
    await settledAndEmpty(client, session);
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

  test("a follow-up queued during default starts the next turn when it ends, with its user item added then and lastActivity from when it was queued", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    await send(client, session, "default");
    await send(client, session, "silent please", "queue");
    const queuedAt = (await entityData(client, "session", session)).lastActivity;
    await settledAndEmpty(client, session);
    const list = await items(client, session);
    const closing = list.findIndex(
      (item) => item.kind === "agent" && !item.streaming && item.text.startsWith("All done"),
    );
    const followUp = list.findIndex(
      (item) => item.kind === "user" && item.text === "silent please",
    );
    expect(closing).toBeGreaterThan(0);
    expect(followUp).toBe(closing + 1);
    expect((await entityData(client, "session", session)).lastActivity).toBe(queuedAt);
  });

  test("a steer to an agent that does not steer, during a turn, is unsupported; while no turn runs it starts a turn", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "approver");
    await send(client, session, "go", "steer");
    await waitForState(client, session, "needs-you");
    expect(await refusal(send(client, session, "also this", "steer"))).toEqual({
      code: "unsupported",
      message: 'The agent "approver" cannot take a message during a turn',
    });
    expect(await queueOf(client, session)).toEqual([]);
    expect(await refusal(send(client, session, "also this"))).toMatchObject({
      code: "session_busy",
    });
  });
});

describe("steering", () => {
  test("a steer during steps is taken between two tools: the entry goes, its user item follows a tool, and Steered follows it", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    await client.client.call("timeline.subscribe", { session });
    const from = client.events.length;
    await send(client, session, "steps");
    await waitForItem(client, session, isTool, "the first tool");
    await send(client, session, "Look at the tests too", "steer");
    await settledAndEmpty(client, session);
    const list = await items(client, session);
    const steered = list.findIndex(
      (item) => item.kind === "user" && item.text === "Look at the tests too",
    );
    expect(list[steered - 1]).toMatchObject({ kind: "tool", status: "done" });
    expect(list[steered + 1]).toMatchObject({
      kind: "agent",
      author: fakeAuthor,
      text: "Steered: Look at the tests too",
    });
    expect(list.filter(isTool)).toHaveLength(5);
    expect(queueChanges(client, session, from).map((queue) => queue.count)).toEqual(
      expect.arrayContaining([1, 0]),
    );
    expect(states(client, session, from).at(-1)).toBe("done");
    expect(userTexts(list)).toEqual(["steps", "Look at the tests too"]);
  });

  test("a steer during deaf-steer shows as a steer, cannot be removed, turns into a follow-up when the turn ends normally, and starts the next turn at once", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    await send(client, session, "deaf-steer");
    await send(client, session, "silent steer", "steer");
    const [entry] = await queueOf(client, session);
    expect(entry).toMatchObject({ kind: "steer", text: "silent steer" });
    expect(
      await refusal(
        client.client.call("sessions.unqueue", { session, entry: entry?.id as string }),
      ),
    ).toEqual({
      code: "already_sent",
      message:
        "The message was already handed to the agent, so it cannot be removed from the queue",
    });
    await settledAndEmpty(client, session);
    const list = await items(client, session);
    expect(userTexts(list)).toEqual(["deaf-steer", "silent steer"]);
    expect(list.some((item) => item.kind === "agent" && item.text.startsWith("Steered"))).toBe(
      false,
    );
  });

  test("a steer during late-steer is answered before the turn ends", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    await send(client, session, "late-steer");
    await waitForItem(client, session, (item) => item.kind === "agent", "late-steer's message");
    await send(client, session, "One more thing", "steer");
    await settledAndEmpty(client, session);
    const list = await items(client, session);
    expect(list.map((item) => item.kind)).toEqual(["user", "agent", "user", "agent"]);
    expect(list.at(-1)).toMatchObject({ text: "Steered: One more thing" });
  });

  test("a steer while the turn waits on a trust request waits, and is taken once trust is answered", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client, "ask");
    const session = await startSession(client, "fake", project);
    await send(client, session, "steps");
    const [request] = await waitForOpenRequests(client, session);
    await send(client, session, "Also this", "steer");
    expect((await queueOf(client, session)).map((entry) => entry.kind)).toEqual(["steer"]);
    expect(userTexts(await items(client, session))).toEqual(["steps"]);
    await client.client.call("sessions.answer", {
      session,
      request: request?.request as string,
      answer: { kind: "trust", trusted: true },
    });
    await settledAndEmpty(client, session);
    const list = await items(client, session);
    expect(userTexts(list)).toEqual(["steps", "Also this"]);
    expect(list.some((item) => item.kind === "agent" && item.text === "Steered: Also this")).toBe(
      true,
    );
  });

  test("a steer while the turn waits on a trust request becomes a follow-up when the turn is stopped, and the queue waits", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client, "ask");
    const session = await startSession(client, "fake", project);
    await send(client, session, "steps");
    await waitForOpenRequests(client, session);
    await send(client, session, "Also this", "steer");
    await client.client.call("sessions.stop", { session });
    expect((await entityData(client, "session", session)).state).toBe("stopped");
    expect((await queueOf(client, session)).map(({ kind, text }) => ({ kind, text }))).toEqual([
      { kind: "follow-up", text: "Also this" },
    ]);
    expect(agentPids(server, session)).toEqual([]);
  });

  test("a steer while the session needs you on an approval is taken after the answer", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    await send(client, session, "approval");
    const [request] = await waitForOpenRequests(client, session);
    await send(client, session, "Also this", "steer");
    await client.client.call("sessions.answer", {
      session,
      request: request?.request as string,
      answer: { kind: "approval", choice: "once" },
    });
    await settledAndEmpty(client, session);
    const list = await items(client, session);
    const steered = list.findIndex((item) => item.kind === "user" && item.text === "Also this");
    const answered = list.findIndex((item) => item.kind === "request");
    expect(steered).toBeGreaterThan(answered);
    expect(list[steered + 1]).toMatchObject({ kind: "agent", text: "Steered: Also this" });
  });
});

describe("the queue's limits and removal", () => {
  test("the 21st entry of a session is queue_full", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    await send(client, session, "slow");
    for (let index = 0; index < 20; index++) await send(client, session, "silent", "queue");
    expect(await refusal(send(client, session, "silent", "queue"))).toEqual({
      code: "queue_full",
      message: "The session's queue already holds 20 messages, its most, so it cannot take another",
    });
    expect((await entityData(client, "session", session)).queue).toEqual({
      count: 20,
      version: 20,
    });
    await client.client.call("sessions.stop", { session });
  });

  test("the entry past the server's limit, in a setup with a smaller one, is queue_full", async () => {
    await start("few-queued");
    const client = await connect();
    const project = await addProject(client);
    const first = await startSession(client, "fake", project);
    const second = await startSession(client, "fake", project);
    await send(client, first, "slow");
    await send(client, second, "slow");
    for (let index = 0; index < 20; index++) await send(client, first, "silent", "queue");
    for (let index = 20; index < fewQueued; index++) await send(client, second, "silent", "queue");
    expect(await refusal(send(client, second, "silent", "queue"))).toEqual({
      code: "queue_full",
      message: `The server already holds ${fewQueued} queued messages, its most, so it cannot take another`,
    });
    await client.client.call("sessions.stop", { session: first });
    await client.client.call("sessions.stop", { session: second });
  });

  test("an unqueue that meets a follow-up as it drains: either the turn runs it and the unqueue is not_found, or it is removed and never runs", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    await send(client, session, "default");
    await send(client, session, "silent once", "queue");
    const [entry] = await queueOf(client, session);
    await waitForItem(
      client,
      session,
      (item) => item.kind === "tool" && item.tool.kind === "edit",
      "the default script's edit",
    );
    const outcome = await client.client
      .call("sessions.unqueue", { session, entry: entry?.id as string })
      .then(
        () => "removed",
        (error: unknown) => callFailure(error).code,
      );
    await settledAndEmpty(client, session);
    const ran = userTexts(await items(client, session)).filter((text) => text === "silent once");
    if (outcome === "removed") {
      expect(ran).toEqual([]);
    } else {
      expect(outcome).toBe("not_found");
      expect(ran).toEqual(["silent once"]);
    }
  });
});

describe("failures, restarts and clients", () => {
  test("an agent process that crashes during a turn fails the turn, and the follow-up waits", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
    await send(client, session, "slow");
    await send(client, session, "silent later", "queue");
    await waitForItem(client, session, (item) => item.kind === "agent", "slow's message");
    const [pid] = agentPids(server, session);
    process.kill(pid as number, "SIGKILL");
    await waitForState(client, session, "error");
    expect((await queueOf(client, session)).map(({ kind, text }) => ({ kind, text }))).toEqual([
      { kind: "follow-up", text: "silent later" },
    ]);
    expect(server.stderr()).not.toContain("as a new turn");
  });

  test.each(["SIGTERM", "SIGKILL"] as const)(
    "a server ended with %s during a turn with an untaken steer and two follow-ups: at the next start the turn is interrupted, the steer is first as a follow-up, and nothing runs until the user sends",
    async (signal) => {
      const server = await start();
      const client = await connect();
      const session = await startSession(client);
      await send(client, session, "slow");
      await send(client, session, "silent one", "queue");
      await send(client, session, "silent steer", "steer");
      await send(client, session, "silent two", "queue");
      if (signal === "SIGTERM") {
        await stop(server);
      } else {
        server.child.kill("SIGKILL");
        await withTimeout(server.exited, 10_000, "the server to exit");
      }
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
      await settledAndEmpty(later, session);
      expect(userTexts(await items(later, session))).toEqual([
        "slow",
        "silent now",
        "silent steer",
        "silent one",
        "silent two",
      ]);
    },
  );

  test("a turn that ends normally with no client connected drains the queue, and a client that connects later sees the turns that ran", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    await send(client, session, "default");
    await send(client, session, "silent one", "queue");
    await send(client, session, "silent two", "queue");
    client.close();
    const later = await connect();
    await settledAndEmpty(later, session);
    expect(userTexts(await items(later, session))).toEqual(["default", "silent one", "silent two"]);
  });

  test("a follow-up queued by one connection is seen by another through the directory's queue version and sessions.queue", async () => {
    await start();
    const one = await connect();
    const two = await connect();
    const session = await startSession(one);
    await one.client.call("sessions.rename", { session, title: "Queue visibility" });
    await send(one, session, "slow");
    await waitForItem(one, session, (item) => item.kind === "agent", "slow's message");
    await send(one, session, "silent later", "queue");
    const changes = await until(
      async () => queueChanges(two, session),
      (seen) => seen.some((queue) => queue.count > 0),
      "the other connection to see the queue change",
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

describe("migration 7", () => {
  test("a database at version 6 is backed up and migrated to version 7, and every session has an empty queue", async () => {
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
