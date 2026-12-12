import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  maxArchivedReads,
  type Entity,
  type KnownEvent,
  type MachineEntity,
  type SessionEntity,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { latestVersion, migrations } from "./migrations.ts";
import {
  addProject,
  connect,
  dataDir,
  folder,
  start,
  startSession,
  stop,
  turn,
  useSessionServers,
} from "./test-session-server.ts";
import { residentBytes, withTimeout, type ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

useSessionServers();

const waitOptions = { timeout: 60_000, interval: 20 };

function sessionChanges(events: readonly KnownEvent[], session: string): SessionEntity[] {
  return events.flatMap((event) =>
    event.name === "directory.changed"
      ? event.data.entities.filter(
          (entity): entity is SessionEntity => entity.kind === "session" && entity.id === session,
        )
      : [],
  );
}

function lastData(client: ProtocolClient, session: string): SessionEntity["data"] | undefined {
  return sessionChanges(client.events, session).at(-1)?.data;
}

async function read(client: ProtocolClient, session: string): Promise<SessionEntity["data"]> {
  const [entity] = (await client.client.call("sessions.get", { sessions: [session] })).sessions;
  if (entity === undefined) throw new Error(`No session ${session}`);
  return entity.data;
}

async function expectChangeBeforeReply(
  client: ProtocolClient,
  other: ProtocolClient,
  session: string,
  call: () => Promise<unknown>,
  expected: Partial<SessionEntity["data"]>,
): Promise<void> {
  const from = client.events.length;
  const otherFrom = other.events.length;
  await call();
  expect(sessionChanges(client.events.slice(from), session).at(-1)?.data).toMatchObject(expected);
  await vi.waitFor(() => {
    expect(sessionChanges(other.events.slice(otherFrom), session).at(-1)?.data).toMatchObject(
      expected,
    );
  }, waitOptions);
}

async function expectLatestTitle(
  first: ProtocolClient,
  second: ProtocolClient,
  session: string,
): Promise<void> {
  const { title } = await read(second, session);
  expect(["From the first", "From the second"]).toContain(title);
  await vi.waitFor(() => {
    expect(lastData(first, session)?.title).toBe(title);
    expect(lastData(second, session)?.title).toBe(title);
  }, waitOptions);
}

describe("the session list's methods on the server", () => {
  test("each method changes the session, before its reply on the same connection, and another client sees it", async () => {
    await start();
    const client = await connect();
    const other = await connect();
    const session = await startSession(client);
    const call = client.client.call.bind(client.client);
    await expectChangeBeforeReply(
      client,
      other,
      session,
      () => call("sessions.rename", { session, title: "  Fix the build " }),
      {
        title: "Fix the build",
      },
    );
    await expectChangeBeforeReply(
      client,
      other,
      session,
      () => call("sessions.pin", { session, pinned: true }),
      {
        pinnedAt: expect.any(Number),
      },
    );
    const until = Date.now() + 60 * 60_000;
    await expectChangeBeforeReply(
      client,
      other,
      session,
      () => call("sessions.snooze", { session, until }),
      {
        snoozedUntil: until,
      },
    );
    await expectChangeBeforeReply(
      client,
      other,
      session,
      () => call("sessions.snooze", { session, until: null }),
      {
        snoozedUntil: null,
      },
    );
    await expectChangeBeforeReply(
      client,
      other,
      session,
      () => call("sessions.markUnread", { session }),
      {
        unread: true,
      },
    );
    await expectChangeBeforeReply(
      client,
      other,
      session,
      () => call("sessions.markRead", { session }),
      {
        unread: false,
      },
    );
    const from = client.events.length;
    await expectChangeBeforeReply(
      client,
      other,
      session,
      () => call("sessions.archive", { session, archived: true }),
      {
        archivedAt: expect.any(Number),
        pinnedAt: null,
      },
    );
    const machine = client.events
      .slice(from)
      .flatMap((event) => (event.name === "directory.changed" ? event.data.entities : []))
      .find((entity): entity is MachineEntity => entity.kind === "machine");
    expect(machine?.data.archivedSessions).toBe(1);
    expect((await call("sessions.archived", {})).sessions.map((entity) => entity.id)).toEqual([
      session,
    ]);
    expect(
      (await call("directory.subscribe", {})).entities.map((entity) => entity.id),
    ).not.toContain(session);
    await expectChangeBeforeReply(
      client,
      other,
      session,
      () => call("sessions.archive", { session, archived: false }),
      {
        archivedAt: null,
      },
    );
    expect(await call("sessions.get", { sessions: [session, "nope"] })).toMatchObject({
      sessions: [{ kind: "session", id: session }],
      missing: ["nope"],
    });
    expect(await call("sessions.archived", {})).toMatchObject({ sessions: [], next: null });
  });

  test("a default turn makes the session unread, and marking what the client holds after it makes it read", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "default")).toBe("done");
    expect(lastData(client, session)?.unread).toBe(true);
    const { seq } = await client.client.call("timeline.subscribe", { session });
    await client.client.call("sessions.markRead", { session, seq: seq - 1 });
    expect((await read(client, session)).unread).toBe(true);
    await client.client.call("sessions.markRead", { session, seq });
    expect((await read(client, session)).unread).toBe(false);
  });

  test("a session snoozed a second ahead wakes, and a subscriber receives the change", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
    await client.client.call("sessions.snooze", { session, until: Date.now() + 1000 });
    await vi.waitFor(() => {
      const changes = sessionChanges(client.events, session);
      expect(changes.some((change) => change.data.snoozedUntil !== null)).toBe(true);
      expect(changes.at(-1)?.data.snoozedUntil).toBeNull();
    }, waitOptions);
    expect(server.stderr()).toContain(`Woke session ${session}: its snooze ended`);
  });

  test("a pin and an archive at once from two connections leave the session archived and unpinned on both, and two renames leave the later", async () => {
    await start();
    const first = await connect();
    const second = await connect();
    const session = await startSession(first);
    const settled = await Promise.allSettled([
      first.client.call("sessions.pin", { session, pinned: true }),
      second.client.call("sessions.archive", { session, archived: true }),
    ]);
    expect(settled[1].status).toBe("fulfilled");
    for (const client of [first, second]) {
      await vi.waitFor(() => {
        expect(lastData(client, session)).toMatchObject({
          archivedAt: expect.any(Number),
          pinnedAt: null,
        });
      }, waitOptions);
    }
    await Promise.all([
      first.client.call("sessions.rename", { session, title: "From the first" }),
      second.client.call("sessions.rename", { session, title: "From the second" }),
    ]);
    await expectLatestTitle(first, second, session);
  });

  test("the later rename reaches a client that resumes reading after both replies", async () => {
    await start();
    const first = await connect();
    const second = await connect();
    const session = await startSession(first);
    await first.client.call("sessions.rename", { session, title: "From the first" });
    first.socket.pause();
    await second.client.call("sessions.rename", { session, title: "From the second" });
    expect(lastData(first, session)?.title).toBe("From the first");
    first.socket.resume();
    await expectLatestTitle(first, second, session);
    expect(lastData(first, session)?.title).toBe("From the second");
  });
});

describe("across restarts", () => {
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    test(`a pin, a snooze, an archive and an unread mark are kept after ${signal}, and a snooze that passed while stopped has woken`, async () => {
      let server = await start();
      const client = await connect();
      const project = await addProject(client);
      const sessions = await Promise.all(
        Array.from({ length: 3 }, () => startSession(client, "fake", project)),
      );
      const [kept, archived, passing] = sessions as [string, string, string];
      const until = Date.now() + 60 * 60_000;
      await client.client.call("sessions.pin", { session: kept, pinned: true });
      await client.client.call("sessions.snooze", { session: kept, until });
      await client.client.call("sessions.markUnread", { session: kept });
      await client.client.call("sessions.archive", { session: archived, archived: true });
      const soon = Date.now() + 1000;
      await client.client.call("sessions.snooze", { session: passing, until: soon });
      const before = await read(client, kept);
      if (signal === "SIGTERM") await stop(server);
      else {
        server.child.kill("SIGKILL");
        await withTimeout(server.exited, 10_000, "the server to exit");
      }
      await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(soon), waitOptions);
      server = await start();
      const next = await connect();
      expect(await read(next, kept)).toMatchObject({
        pinnedAt: before.pinnedAt,
        snoozedUntil: until,
        unread: true,
        archivedAt: null,
      });
      expect((await read(next, archived)).archivedAt).toEqual(expect.any(Number));
      expect((await read(next, passing)).snoozedUntil).toBeNull();
      expect(server.stderr()).toContain(`Woke session ${passing}: its snooze ended`);
      const { entities } = await next.client.call("directory.subscribe", {});
      expect(entities.map((entity) => entity.id)).not.toContain(archived);
      expect(
        entities.find((entity): entity is MachineEntity => entity.kind === "machine")?.data
          .archivedSessions,
      ).toBe(1);
    });
  }
});

/**
 * The most the server's resident memory may be while it starts with 100,000 archived sessions and
 * pages through them. Measured on Linux x64 with Node 26: the server peaked at 175 MiB, and the same
 * server changed to hold every archived session in the directory and in memory peaked at 624 MiB.
 */
const manyArchivedMemoryBound = 300 * 1024 * 1024;

describe("many archived sessions", () => {
  const count = 100_000;

  function store(project: string): void {
    const db = new DatabaseSync(join(dataDir, "server.db"));
    const insert = db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq, archived_at) VALUES (?, ?, 'fake', ?, 'done', 1, 1, 0, ?)",
    );
    db.exec("BEGIN");
    for (let index = 0; index < count; index++) {
      const id = `a${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`;
      insert.run(
        id,
        project,
        `Archived spike ${index} ${"🐋".repeat(80)}`,
        1_700_000_000_000 + index,
      );
    }
    db.exec("COMMIT");
    db.close();
  }

  test("100,000 archived sessions are left out of the reset, paged and searched in bounded calls, while another connection is served and memory stays bounded", async () => {
    let server = await start();
    const setup = await connect();
    const project = await addProject(setup);
    await stop(server);
    store(project);

    server = await start();
    const pid = server.child.pid as number;
    let peak = residentBytes(pid);
    const client = await connect();
    const other = await connect();
    let slowestPing = 0;
    const timed = async <T>(call: () => Promise<T>): Promise<T> => {
      const pinged = (async () => {
        const sent = Date.now();
        await withTimeout(other.client.call("ping", {}), 5000, "a ping");
        slowestPing = Math.max(slowestPing, Date.now() - sent);
      })();
      const [result] = await Promise.all([call(), pinged]);
      peak = Math.max(peak, residentBytes(pid));
      return result;
    };

    const reset = await timed(() => client.client.call("directory.subscribe", {}));
    expect(reset.entities.filter((entity: Entity) => entity.kind === "session")).toEqual([]);
    expect(
      reset.entities.find((entity): entity is MachineEntity => entity.kind === "machine")?.data
        .archivedSessions,
    ).toBe(count);

    const page = (params: Params<"sessions.archived">): Promise<Result<"sessions.archived">> =>
      timed(() => client.client.call("sessions.archived", params));
    let listed = 0;
    let pages = 0;
    let next = (await page({})).next;
    while (next !== null && pages < 100) {
      const result = await page({ before: next });
      listed += result.sessions.length;
      pages++;
      next = result.next;
    }
    expect(listed).toBe(100 * 50);

    const searches: Result<"sessions.archived">[] = [await page({ query: "nothing" })];
    for (let before = searches[0]?.next; before; before = searches.at(-1)?.next ?? null) {
      searches.push(await page({ query: "nothing", before }));
    }
    expect(searches.map((result) => result.sessions.length)).toEqual(
      Array.from({ length: count / maxArchivedReads }, () => 0),
    );
    expect(searches.at(-1)?.next).toBeNull();

    expect(slowestPing).toBeLessThan(2000);
    expect(peak).toBeLessThan(manyArchivedMemoryBound);
  });
});

describe("migration 10", () => {
  test("a database at version 9 is backed up and migrated, and its sessions are read, not pinned, not snoozed and not archived", async () => {
    const old = await start("real-nine");
    await stop(old);
    const project = "4c1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    const sessions = [
      "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
      "7a2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e",
    ];
    const dbPath = join(dataDir, "server.db");
    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(9);
    db.prepare(
      "INSERT INTO projects (id, name, path, trust) VALUES (?, 'project', ?, 'trusted')",
    ).run(project, folder);
    for (const [index, session] of sessions.entries()) {
      db.prepare(
        "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES (?, ?, 'fake', ?, 'done', 1, 1, 4)",
      ).run(session, project, index === 0 ? "" : "An older title");
    }
    db.close();

    const server = await start();
    expect(server.stderr()).toContain(
      "Running migration 10: add read marks, pins, snoozes, archiving and the user's titles to sessions",
    );
    const backups = readdirSync(join(dataDir, "backups"));
    expect(backups).toEqual([expect.stringMatching(/^server-v9-\d{8}T\d{6}Z\.db$/)]);
    const backup = new DatabaseSync(join(dataDir, "backups", backups[0] ?? ""), { readOnly: true });
    expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(9);
    backup.close();

    const client = await connect();
    const { entities } = await client.client.call("directory.subscribe", {});
    const migrated = entities.filter(
      (entity): entity is SessionEntity => entity.kind === "session",
    );
    expect(migrated.map((entity) => entity.id)).toEqual(sessions);
    for (const entity of migrated) {
      expect(entity.data).toMatchObject({
        unread: false,
        pinnedAt: null,
        snoozedUntil: null,
        archivedAt: null,
      });
    }
    expect(migrated[1]?.data.title).toBe("An older title");
    expect(
      entities.find((entity): entity is MachineEntity => entity.kind === "machine")?.data
        .archivedSessions,
    ).toBe(0);
    const stored = new DatabaseSync(dbPath, { readOnly: true });
    expect(stored.prepare("PRAGMA user_version").get()?.user_version).toBe(
      latestVersion(migrations),
    );
    expect(
      stored.prepare("SELECT DISTINCT title_by_user, unread_by, pinned_at FROM sessions").all(),
    ).toEqual([{ title_by_user: 0, unread_by: null, pinned_at: null }]);
    stored.close();
  });
});
